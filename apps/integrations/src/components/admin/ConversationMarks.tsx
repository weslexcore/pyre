// What kind of conversation this is, as icons before its name: one a saved
// routine opened, and one that is shared (with this person, or by them).
// Used by the history list and the chat's top bar, so the two agree.
import { PeopleIcon, RoutineIcon } from './ChatIcons';

export function ConversationMarks({
  routine,
  sharedBy,
  sharedWith,
  className = '',
}: {
  routine: boolean;
  /** Who shared it with this person, when someone did. */
  sharedBy?: string | null;
  /** Who this person shared it with. */
  sharedWith?: string[] | null;
  className?: string;
}) {
  const shared = !!sharedBy || (sharedWith ?? []).length > 0;
  if (!routine && !shared) return null;
  return (
    <span className={`flex shrink-0 items-center gap-1 ${className}`}>
      {routine && (
        <span className="text-[var(--pyre-gold)]/90" title="Opened by a routine">
          <RoutineIcon className="h-3.5 w-3.5" />
          <span className="sr-only">Routine</span>
        </span>
      )}
      {shared && (
        <span
          className="text-sky-300/90"
          title={
            sharedBy
              ? `Shared with you by ${sharedBy}`
              : `Shared with ${(sharedWith ?? []).join(', ')}`
          }
        >
          <PeopleIcon className="h-3.5 w-3.5" />
          <span className="sr-only">Shared</span>
        </span>
      )}
    </span>
  );
}
