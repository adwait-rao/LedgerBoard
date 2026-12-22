import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Decision, MutationAction, Ticket, User } from '../../shared/types';
import { TextureButton } from './TextureButton';

interface DecisionModalProps {
  user: User;
  tickets: Ticket[];
  initialLinkedTicketIds?: string[];
  replacingDecision?: Decision | null;
  onMutate: (action: MutationAction) => void;
  onClose: () => void;
}

export function DecisionModal({
  user,
  tickets,
  initialLinkedTicketIds = [],
  replacingDecision = null,
  onMutate,
  onClose,
}: DecisionModalProps) {
  const [title, setTitle] = useState(replacingDecision ? replacingDecision.title : '');
  const [decisionText, setDecisionText] = useState('');
  const [rationale, setRationale] = useState('');
  const [linkedIds, setLinkedIds] = useState<string[]>(
    replacingDecision ? replacingDecision.linkedTicketIds : initialLinkedTicketIds,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleTicket = (id: string) => {
    setLinkedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !decisionText.trim()) {
      setError('Title and what we decided are both required.');
      return;
    }

    const newId = `dec_${crypto.randomUUID().slice(0, 12)}`;
    if (replacingDecision) {
      onMutate({
        type: 'decision.replace',
        payload: {
          oldDecisionId: replacingDecision.id,
          newDecision: {
            id: newId,
            title: title.trim(),
            decisionText: decisionText.trim(),
            rationale: rationale.trim(),
            linkedTicketIds: linkedIds,
          },
        },
      });
    } else {
      onMutate({
        type: 'decision.create',
        payload: {
          id: newId,
          title: title.trim(),
          decisionText: decisionText.trim(),
          rationale: rationale.trim(),
          linkedTicketIds: linkedIds,
        },
      });
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1C2430]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={replacingDecision ? `Replace ${replacingDecision.key}` : 'Log decision'}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[560px] max-h-[92dvh] sm:max-h-[90vh] bg-white border border-[#E3E6EB] rounded-t-2xl sm:rounded-lg shadow-[0_20px_50px_rgba(28,36,48,0.18)] flex flex-col overflow-hidden pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-9 h-1 rounded-full bg-[#D1D6DE] mx-auto mt-2.5" aria-hidden="true" />
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E3E6EB]">
          <div>
            <h2 className="text-[16px] font-semibold text-[#1C2430]">
              {replacingDecision ? `Replace ${replacingDecision.key}` : 'Log decision'}
            </h2>
            <p className="text-[12px] text-[#5B6472] mt-0.5">
              Author: {user.name} · Date recorded automatically
            </p>
          </div>
          <TextureButton
            variant="icon"
            size="icon"
            onClick={onClose}
            aria-label="Close decision dialog"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </TextureButton>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          {replacingDecision && (
            <div className="p-3 rounded-lg border border-[#E3E6EB] bg-[#F7F8FA] text-[13px] text-[#5B6472]">
              <span className="font-mono text-[#1C2430]">{replacingDecision.key}</span> will be
              marked <strong>Replaced</strong> and linked directly to this new entry.
            </div>
          )}

          <div>
            <label htmlFor="dec-title" className="block text-[13px] font-medium text-[#1C2430] mb-1">
              Title <span className="text-[#B91C1C]">*</span>
            </label>
            <input
              id="dec-title"
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(null);
              }}
              placeholder="e.g. Use fractional keys for card ordering"
              className="w-full h-10 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="dec-what" className="block text-[13px] font-medium text-[#1C2430] mb-1">
              What we decided <span className="text-[#B91C1C]">*</span>
            </label>
            <textarea
              id="dec-what"
              required
              rows={3}
              value={decisionText}
              onChange={(e) => {
                setDecisionText(e.target.value);
                setError(null);
              }}
              placeholder="State the concrete decision clearly so future teammates know what to follow."
              className="w-full p-3 rounded-lg border border-[#E3E6EB] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="dec-why" className="block text-[13px] font-medium text-[#1C2430] mb-1">
              Why <span className="text-[#5B6472] font-normal">(optional)</span>
            </label>
            <textarea
              id="dec-why"
              rows={2}
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              placeholder="Trade-offs considered, constraints, or context."
              className="w-full p-3 rounded-lg border border-[#E3E6EB] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
            />
          </div>

          <div>
            <span className="block text-[13px] font-medium text-[#1C2430] mb-1.5">
              Linked tickets <span className="text-[#5B6472] font-normal">(optional)</span>
            </span>
            {tickets.length === 0 ? (
              <p className="text-[13px] text-[#5B6472]">No tickets on the board yet.</p>
            ) : (
              <div className="max-h-[160px] overflow-y-auto border border-[#E3E6EB] rounded-lg divide-y divide-[#E3E6EB]">
                {tickets.map((t) => {
                  const checked = linkedIds.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className="flex items-center gap-3 px-3 py-2 text-[13px] hover:bg-[#F7F8FA] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTicket(t.id)}
                        className="w-4 h-4 rounded border-[#CBD1DB] text-[#2F6FED] focus:ring-[#2F6FED]"
                      />
                      <span className="font-mono text-[12px] text-[#5B6472] shrink-0">{t.key}</span>
                      <span className="text-[#1C2430] truncate">{t.title}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {error && (
            <div role="alert" className="text-[13px] text-[#991B1B]">
              {error}
            </div>
          )}

          <div className="pt-2 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
            <TextureButton
              variant="minimal"
              size="default"
              onClick={onClose}
              className="w-full sm:w-auto"
            >
              Cancel
            </TextureButton>
            <TextureButton
              type="submit"
              variant="accent"
              size="default"
              className="w-full sm:w-auto"
            >
              {replacingDecision ? 'Save replacement' : 'Log decision'}
            </TextureButton>
          </div>
        </form>
      </div>
    </div>
  );
}
