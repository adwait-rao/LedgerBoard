import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  MutationAction,
  ProjectSnapshot,
  ServerWsMessage,
  SyncEvent,
  Ticket,
  User,
} from '../../shared/types';
import { applyOptimisticAction, applySyncEvent } from '../lib/eventReducer';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface DescriptionConflict {
  ticketId: string;
  draftText: string;
  serverTicket: Ticket;
  message: string;
}

export interface ToastMessage {
  id: string;
  tone: 'error' | 'info' | 'success';
  text: string;
}

interface PendingMutation {
  mutationId: string;
  action: MutationAction;
  rollbackTicket?: Ticket;
}

function makeMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `mut_${crypto.randomUUID()}`;
  }
  return `mut_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function useProjectSync(
  projectId: string | null,
  keyPrefix: string,
  user: User | null,
  onKicked?: (reason: string) => void,
) {
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('offline');
  const [pendingCount, setPendingCount] = useState(0);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [descriptionConflict, setDescriptionConflict] = useState<DescriptionConflict | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const manualDisconnectRef = useRef(false);
  const pendingRef = useRef<Map<string, PendingMutation>>(new Map());
  const snapshotRef = useRef<ProjectSnapshot | null>(null);
  const onKickedRef = useRef(onKicked);
  const toastTimerRef = useRef<number | null>(null);

  onKickedRef.current = onKicked;

  const showToast = useCallback((tone: ToastMessage['tone'], text: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: makeMutationId(), tone, text });
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const updateSnapshot = useCallback(
    (updater: (prev: ProjectSnapshot | null) => ProjectSnapshot | null) => {
      setSnapshot((prev) => {
        const next = updater(prev);
        snapshotRef.current = next;
        if (next) lastSeqRef.current = Math.max(lastSeqRef.current, next.seq);
        return next;
      });
    },
    [],
  );

  const clearReconnectTimer = () => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  };

  const replayPendingOptimistic = useCallback(
    (base: ProjectSnapshot): ProjectSnapshot => {
      if (!user) return base;
      let next = base;
      for (const p of pendingRef.current.values()) {
        next = applyOptimisticAction(next, p.action, { id: user.id, name: user.name }, keyPrefix);
      }
      return next;
    },
    [keyPrefix, user],
  );

  const flushPendingMutations = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    for (const pending of pendingRef.current.values()) {
      ws.send(
        JSON.stringify({
          type: 'mutate',
          mutationId: pending.mutationId,
          action: pending.action,
        }),
      );
    }
  }, []);

  const connect = useCallback(() => {
    if (!projectId || !user) return;
    clearReconnectTimer();
    manualDisconnectRef.current = false;

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws/projects/${encodeURIComponent(projectId)}?lastSeq=${lastSeqRef.current}`;
    setStatus(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
      setStatus('connected');
      // Wait briefly for snapshot/replay before flushing queued mutations
      window.setTimeout(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          flushPendingMutations();
        }
      }, 60);
    };

    ws.onmessage = (event) => {
      let msg: ServerWsMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerWsMessage;
      } catch {
        return;
      }

      if (msg.type === 'snapshot') {
        lastSeqRef.current = msg.snapshot.seq;
        updateSnapshot(() => replayPendingOptimistic(msg.snapshot));
        return;
      }

      if (msg.type === 'events_replay') {
        updateSnapshot((prev) => {
          if (!prev) return prev;
          let next = prev;
          for (const ev of msg.events as SyncEvent[]) {
            next = applySyncEvent(next, ev);
          }
          next = { ...next, seq: Math.max(next.seq, msg.currentSeq) };
          lastSeqRef.current = next.seq;
          return replayPendingOptimistic(next);
        });
        if (msg.events.length > 0) {
          showToast(
            'info',
            `Reconnected and synced ${msg.events.length} missed ${msg.events.length === 1 ? 'change' : 'changes'}.`,
          );
        }
        return;
      }

      if (msg.type === 'event') {
        lastSeqRef.current = Math.max(lastSeqRef.current, msg.event.seq);
        updateSnapshot((prev) => (prev ? applySyncEvent(prev, msg.event) : prev));
        return;
      }

      if (msg.type === 'mutation_ack') {
        const pending = pendingRef.current.get(msg.mutationId);
        pendingRef.current.delete(msg.mutationId);
        setPendingCount(pendingRef.current.size);

        if (msg.ok) {
          if (msg.serverTicket) {
            updateSnapshot((prev) =>
              prev
                ? {
                    ...prev,
                    tickets: prev.tickets.map((t) =>
                      t.id === msg.serverTicket!.id ? msg.serverTicket! : t,
                    ),
                  }
                : prev,
            );
          }
          if (msg.serverDecision) {
            updateSnapshot((prev) =>
              prev
                ? {
                    ...prev,
                    decisions: prev.decisions.map((d) =>
                      d.id === msg.serverDecision!.id ? msg.serverDecision! : d,
                    ),
                  }
                : prev,
            );
          }
          return;
        }

        // Rejected mutation — handle outdated description conflict preserving user draft
        if (
          msg.code === 'CONFLICT_DESCRIPTION' &&
          msg.serverTicket &&
          pending?.action.type === 'ticket.update' &&
          pending.action.payload.descriptionUpdate
        ) {
          const draftText = pending.action.payload.descriptionUpdate.text;
          updateSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  tickets: prev.tickets.map((t) =>
                    t.id === msg.serverTicket!.id ? msg.serverTicket! : t,
                  ),
                }
              : prev,
          );
          setDescriptionConflict({
            ticketId: msg.serverTicket.id,
            draftText,
            serverTicket: msg.serverTicket,
            message:
              msg.error ||
              'Someone updated this description while you were editing. Your draft was kept.',
          });
          showToast('error', 'Description conflict — your draft is preserved.');
          return;
        }

        // Roll back rejected optimistic change by requesting fresh snapshot
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'sync_request', lastSeq: 0 }));
        }
        showToast('error', msg.error || 'Change was rejected and rolled back.');
        return;
      }

      if (msg.type === 'presence') {
        updateSnapshot((prev) =>
          prev
            ? {
                ...prev,
                onlineUserIds: msg.onlineUserIds,
                ...(msg.members ? { members: msg.members } : {}),
                ...(msg.myRole ? { myRole: msg.myRole } : {}),
              }
            : prev,
        );
        return;
      }

      if (msg.type === 'kicked') {
        manualDisconnectRef.current = true;
        setStatus('offline');
        showToast('error', msg.reason || 'You were removed from this team.');
        onKickedRef.current?.(msg.reason || 'Removed from team');
      }
    };

    ws.onclose = (ev) => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (ev.code === 4003) {
        manualDisconnectRef.current = true;
        setStatus('offline');
        onKickedRef.current?.(ev.reason || 'Removed from team');
        return;
      }
      if (manualDisconnectRef.current) {
        setStatus('offline');
        return;
      }
      setStatus('reconnecting');
      const delay = Math.min(8000, 600 * Math.pow(1.6, reconnectAttemptRef.current));
      reconnectAttemptRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        if (!manualDisconnectRef.current) {
          connect();
        }
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }, [flushPendingMutations, projectId, replayPendingOptimistic, showToast, updateSnapshot, user]);

  useEffect(() => {
    lastSeqRef.current = 0;
    pendingRef.current.clear();
    setPendingCount(0);
    setDescriptionConflict(null);
    setSnapshot(null);
    snapshotRef.current = null;
    reconnectAttemptRef.current = 0;

    if (!projectId || !user) {
      setStatus('offline');
      return;
    }

    connect();

    // Also keepalive ping every 25s
    const pingTimer = window.setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);

    return () => {
      manualDisconnectRef.current = true;
      clearReconnectTimer();
      window.clearInterval(pingTimer);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };
  }, [connect, projectId, user]);

  const disconnect = useCallback(() => {
    manualDisconnectRef.current = true;
    clearReconnectTimer();
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setStatus('offline');
    showToast('info', 'Disconnected. Edits will queue and sync when you reconnect.');
  }, [showToast]);

  const reconnect = useCallback(() => {
    reconnectAttemptRef.current = 0;
    connect();
  }, [connect]);

  const mutate = useCallback(
    (action: MutationAction) => {
      if (!user || !snapshotRef.current) return;

      const mutationId = makeMutationId();
      const rollbackTicket =
        action.type === 'ticket.update'
          ? snapshotRef.current.tickets.find((t) => t.id === action.payload.id)
          : undefined;

      // Apply immediately in the UI (optimistic update)
      pendingRef.current.set(mutationId, { mutationId, action, rollbackTicket });
      setPendingCount(pendingRef.current.size);
      updateSnapshot((prev) =>
        prev ? applyOptimisticAction(prev, action, { id: user.id, name: user.name }, keyPrefix) : prev,
      );

      // Send over WebSocket if connected; otherwise keep in queue for reconnect
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'mutate',
            mutationId,
            action,
          }),
        );
      }
    },
    [keyPrefix, updateSnapshot, user],
  );

  const clearDescriptionConflict = useCallback((ticketId?: string) => {
    setDescriptionConflict((prev) => {
      if (!prev) return null;
      if (!ticketId || prev.ticketId === ticketId) return null;
      return prev;
    });
  }, []);

  const applyServerSnapshot = useCallback((nextSnapshot: ProjectSnapshot) => {
    lastSeqRef.current = Math.max(lastSeqRef.current, nextSnapshot.seq);
    snapshotRef.current = nextSnapshot;
    setSnapshot(nextSnapshot);
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  return {
    snapshot,
    status,
    pendingCount,
    toast,
    dismissToast,
    descriptionConflict,
    clearDescriptionConflict,
    mutate,
    applyServerSnapshot,
    disconnect,
    reconnect,
    showToast,
  };
}
