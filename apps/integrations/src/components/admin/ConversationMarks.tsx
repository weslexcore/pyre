// What kind of conversation this is, as icons before its name: one a saved
// routine opened, one that belongs to a task (comments on it named the
// agent), and one that is shared (with this person, or by them).
// Used by the history list and the chat's top bar, so the two agree.
import type { TaskLink } from '@/lib/knowledge/history';
import { PeopleIcon, RoutineIcon, TaskIcon } from './ChatIcons';

export function ConversationMarks({
  routine,
  task,
  sharedBy,
  sharedWith,
  className = '',
}: {
  routine: boolean;
  /** The task it belongs to, when it is one's conversation. */
  task?: Pick<TaskLink, 'title' | 'noun'> | null;
  /** Who shared it with this person, when someone did. */
  sharedBy?: string | null;
  /** Who this person shared it with. */
  sharedWith?: string[] | null;
  className?: string;
}) {
  const shared = !!sharedBy || (sharedWith ?? []).length > 0;
  if (!routine && !shared && !task) return null;
  return (
    <span className={`flex shrink-0 items-center gap-1 ${className}`}>
      {routine && (
        <span className="text-[var(--pyre-gold)]/90" title="Opened by a routine">
          <RoutineIcon className="h-3.5 w-3.5" />
          <span className="sr-only">Routine</span>
        </span>
      )}
      {task && (
        <span
          className="text-emerald-300/90"
          data-testid="task-mark"
          title={`Linked to the ${task.noun}: ${task.title}`}
        >
          <TaskIcon className="h-3.5 w-3.5" />
          <span className="sr-only">Linked to a {task.noun}</span>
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
