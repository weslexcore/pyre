import { Button, Text } from '@react-email/components';
import { button, COLORS, EmailLayout, heading, text } from '../components/EmailLayout';
import type { TaskReminderProps } from '../types';

// A reminder set on a card (a task) came due, and email is one of the ways it
// was asked to arrive (lib/boards/reminders). The card's title is the
// reminder: "Call Laurent". The email says when it was set for, who set it
// when that was somebody else, and links the card — the work itself lives on
// the dashboard.

const muted = { ...text, color: COLORS.creme, opacity: 0.7, fontSize: '14px', lineHeight: '22px' };
const detailRow = { ...text, margin: '0 0 4px' };

export function TaskReminder({
  title,
  boardName,
  whenLabel,
  setByName,
  dueLabel,
  notesExcerpt,
  cardUrl,
}: TaskReminderProps) {
  return (
    <EmailLayout preview={`Reminder: ${title}`}>
      <Text style={muted}>Reminder · {whenLabel}</Text>
      <Text style={heading}>{title}</Text>
      {setByName && <Text style={muted}>{setByName} asked for this reminder to reach you.</Text>}
      <Text style={detailRow}>
        <strong>Board:</strong> {boardName}
      </Text>
      {dueLabel && (
        <Text style={detailRow}>
          <strong>Due:</strong> {dueLabel}
        </Text>
      )}
      {notesExcerpt && <Text style={{ ...text, margin: '16px 0 0' }}>{notesExcerpt}</Text>}
      <Button style={{ ...button, marginTop: '20px' }} href={cardUrl}>
        Open the task
      </Button>
    </EmailLayout>
  );
}

TaskReminder.PreviewProps = {
  title: 'Call Laurent about the stove install',
  boardName: 'Founders',
  whenLabel: 'Tue, Dec 22, 9:00 AM',
  dueLabel: 'Dec 23',
  notesExcerpt: 'He said mornings are best. Ask about the second heater.',
  cardUrl:
    'https://pyre-integrations.vercel.app/admin/boards/founders#card-00000000-0000-0000-0000-000000000000',
} satisfies TaskReminderProps;

export default TaskReminder;
