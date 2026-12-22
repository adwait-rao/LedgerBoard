import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { TeamMember } from '../../shared/types';
import type { ConnectionStatus } from '../hooks/useProjectSync';

interface SyncPopoverProps {
  status: ConnectionStatus;
  seq: number;
  pendingCount: number;
  onlineUserIds: string[];
  members: TeamMember[];
  onDisconnect: () => void;
  onReconnect: () => void;
}

export function SyncPopover({
  status,
  seq,
  pendingCount,
  onlineUserIds,
  members,
  onDisconnect,
  onReconnect,
}: SyncPopoverProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  const onlineMembers = members.filter((m) => onlineUserIds.includes(m.userId));
  const label =
    status === 'connected'
      ? 'Live'
      : status === 'reconnecting'
        ? 'Reconnecting'
        : status === 'connecting'
          ? 'Connecting'
          : 'Offline';

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`Sync status: ${label}`}
        className="h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] hover:bg-[#FCFDFE] active:shadow-none shadow-[0_1px_2px_rgba(28,36,48,0.03)] flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
      >
        {status === 'connected' ? (
          <Wifi className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
        ) : status === 'offline' ? (
          <WifiOff className="w-3.5 h-3.5 text-[#B91C1C]" aria-hidden="true" />
        ) : (
          <RefreshCw className="w-3.5 h-3.5 text-[#B45309] animate-spin" aria-hidden="true" />
        )}
        <span>{label}</span>
        {pendingCount > 0 && (
          <span className="text-[12px] text-[#5B6472] tabular-nums">({pendingCount})</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Real-time sync controls"
          className="absolute right-0 mt-2 w-[264px] flat-card p-4 z-40 shadow-[0_10px_28px_rgba(28,36,48,0.12)]"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#1C2430]">Real-time sync</span>
            <span className="text-[12px] font-mono tabular-nums text-[#5B6472]">seq {seq}</span>
          </div>

          <div className="mt-3 space-y-1.5 text-[12px] text-[#5B6472]">
            <div className="flex justify-between">
              <span>Connection</span>
              <span className="font-medium text-[#1C2430]">{label}</span>
            </div>
            <div className="flex justify-between">
              <span>Queued edits</span>
              <span className="font-mono tabular-nums text-[#1C2430]">{pendingCount}</span>
            </div>
            <div className="flex justify-between">
              <span>Active viewers</span>
              <span className="tabular-nums text-[#1C2430]">
                {onlineMembers.length > 0
                  ? onlineMembers.map((m) => m.name.split(' ')[0]).join(', ')
                  : 'None'}
              </span>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E3E6EB]">
            {status === 'connected' || status === 'connecting' ? (
              <button
                type="button"
                onClick={() => {
                  onDisconnect();
                }}
                className="w-full h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] hover:bg-[#F7F8FA] active:shadow-none cursor-pointer"
              >
                Disconnect to test queue
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onReconnect();
                }}
                className="w-full h-8 px-3 rounded-lg border border-[#2F6FED] bg-[#2F6FED] text-[13px] font-medium text-white hover:bg-[#255CD0] active:shadow-none cursor-pointer"
              >
                Reconnect &amp; replay
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
