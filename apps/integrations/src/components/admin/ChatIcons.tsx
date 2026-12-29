// Icons for Pyre Agent's chat chrome, the schedule board and shift notes. All decorative: each sits alone in a
// button or link that carries the name itself (aria-label), since there is
// no text beside it.

interface IconProps {
  className?: string;
}

const base = {
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** An X: close. */
export function CloseIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

/** Arrows to opposite corners: open the chat as its full page. */
export function ExpandIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />
    </svg>
  );
}

/** Three rising bars, as many lit as the level (1 to 3): which model the assistant answers with. */
export function IntelligenceIcon({ level, className = 'h-4 w-4' }: IconProps & { level: number }) {
  return (
    <svg {...base} strokeWidth={2.5} aria-hidden="true" className={className}>
      <path d="M3 13v-2" />
      <path d="M8 13V7.5" opacity={level >= 2 ? 1 : 0.3} />
      <path d="M13 13V3" opacity={level >= 3 ? 1 : 0.3} />
    </svg>
  );
}

/** A paper plane: send. */
export function SendIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5" />
    </svg>
  );
}

/** A flame: Pyre Agent's launcher. */
export function FlameIcon({ className = 'h-6 w-6' }: IconProps) {
  return (
    <svg {...base} viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path d="M15.362 5.214A8.252 8.252 0 0 1 12 21 8.25 8.25 0 0 1 6.038 7.047 8.287 8.287 0 0 0 9 9.601a8.983 8.983 0 0 1 3.361-6.867 8.21 8.21 0 0 0 3 2.48Z" />
      <path d="M12 18a3.75 3.75 0 0 0 .495-7.468 5.99 5.99 0 0 0-1.925 3.547 5.975 5.975 0 0 1-2.133-1.001A3.75 3.75 0 0 0 12 18Z" />
    </svg>
  );
}

/** A three-looped knot, drawn as one closed line. */
const KNOT_PATH =
  'M12 15.4C14.97 15.4 17.89 14.21 19.59 12.46C21.29 10.7 21.72 8.44 20.83 6.9C19.94 5.36 17.77 4.61 15.4 5.2C13.03 5.79 10.54 7.73 9.06 10.3C7.57 12.87 7.14 15.99 7.81 18.34C8.48 20.7 10.22 22.2 12 22.2C13.78 22.2 15.52 20.7 16.19 18.34C16.86 15.99 16.43 12.87 14.94 10.3C13.46 7.73 10.97 5.79 8.6 5.2C6.23 4.61 4.06 5.36 3.17 6.9C2.28 8.44 2.71 10.7 4.41 12.46C6.11 14.21 9.03 15.4 12 15.4Z';

/**
 * Pyre Agent at work: a streak of light running round a knot while it slowly
 * turns (styles/admin.css).
 */
export function WorkingSpinner({ className = 'h-5 w-5' }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      className={`ask-spinner ${className}`}
    >
      <path d={KNOT_PATH} opacity="0.25" />
      <path className="ask-spinner-streak" d={KNOT_PATH} pathLength={100} />
    </svg>
  );
}

/** Quotation marks: quote the highlighted text. */
export function QuoteIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3 9.5c0-2.5 1-4 3-5M3 9.5h3v3H3v-3ZM9.5 9.5c0-2.5 1-4 3-5M9.5 9.5h3v3h-3v-3Z" />
    </svg>
  );
}

/** Two people: share the conversation. */
export function PeopleIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6 7.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5ZM1.75 13c0-2.2 1.9-3.5 4.25-3.5s4.25 1.3 4.25 3.5M10.5 7.25a2 2 0 1 0-.6-3.9M11.75 9.6c1.5.3 2.5 1.4 2.5 3.15" />
    </svg>
  );
}

/** A paperclip: attach a file. */
export function PaperclipIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M13 7.5 7.8 12.7a3 3 0 0 1-4.3-4.3l5.6-5.6a2 2 0 0 1 2.9 2.9L6.5 11.2a1 1 0 0 1-1.5-1.5L10 4.8" />
    </svg>
  );
}

/** A funnel: filter the list. */
export function FilterIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 3.5h11L9.5 8.25v4L6.5 13.5V8.25L2.5 3.5Z" />
    </svg>
  );
}

/** A printer: open a printable copy. */
export function PrintIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M4.5 6V2.5h7V6M4.5 11.5h-2V6h11v5.5h-2" />
      <path d="M4.5 9.5h7v4h-7z" />
    </svg>
  );
}

/** Two overlapping sheets: copy. */
export function CopyIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </svg>
  );
}

/** A slash in a box: save as a /command. */
export function CommandIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M9.5 5l-3 6" />
    </svg>
  );
}

/** A clock: save as a routine that runs on a schedule. */
export function RoutineIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" />
    </svg>
  );
}

/** A card with a ticked line: the conversation belongs to a task. */
export function TaskIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5.2 8.2l1.9 1.9 3.7-4" />
    </svg>
  );
}

/** A filled square: stop the answer being written. */
export function StopIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" />
    </svg>
  );
}

/** Lines with a plus: add the message to the queue. */
export function QueueIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 4h8M2.5 8h5M2.5 12h5M12 8.5v5M9.5 11h5" />
    </svg>
  );
}

/** A pencil: edit. */
export function EditIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M10.5 3l2.5 2.5L6 12.5l-3 .5.5-3L10.5 3Z" />
    </svg>
  );
}

/** A bin: remove. */
export function TrashIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M6.75 7v3.5M9.25 7v3.5" />
    </svg>
  );
}

/** A circle struck through: call a shift off. */
export function BanIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M4.1 4.1l7.8 7.8" />
    </svg>
  );
}

/** A tick: save. */
export function CheckIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3 8.5l3.25 3.25L13 4.75" />
    </svg>
  );
}

/** Two ticks: mark everything read. */
export function CheckAllIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M1.5 8.5l3 3L10.5 5M8 10.5l1 1L14.5 5" />
    </svg>
  );
}

/** A gear: settings. Drawn on the 24 grid the other gears in admin use. */
export function GearIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true" className={className}>
      <path d="M10.3 3.5h3.4l.5 2.3a6.9 6.9 0 0 1 1.7 1l2.2-.8 1.7 3-1.8 1.5a7 7 0 0 1 0 2l1.8 1.5-1.7 3-2.2-.8a6.9 6.9 0 0 1-1.7 1l-.5 2.3h-3.4l-.5-2.3a6.9 6.9 0 0 1-1.7-1l-2.2.8-1.7-3 1.8-1.5a7 7 0 0 1 0-2L4.2 9l1.7-3 2.2.8a6.9 6.9 0 0 1 1.7-1l.5-2.3Z" />
      <circle cx="12" cy="12" r="2.75" />
    </svg>
  );
}

/** A chevron pointing left: back one. */
export function ChevronLeftIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M10 4L6 8l4 4" />
    </svg>
  );
}

/** A chevron pointing right: on one. */
export function ChevronRightIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

/** Two chain links: attach. */
export function LinkIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.85.85M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.85-.85" />
    </svg>
  );
}

/** Two chain links struck through: detach. */
export function UnlinkIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.85.85M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.85-.85M2.5 2.5l11 11" />
    </svg>
  );
}

/** An arrow into a tray: download. */
export function DownloadIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M8 2.5v7.5M5 7.5l3 3 3-3M3 13h10" />
    </svg>
  );
}

/** An eye: see it as it will read. */
export function EyeIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" />
      <circle cx="8" cy="8" r="1.75" />
    </svg>
  );
}

/** A chevron pointing down: open it up. */
export function ChevronDownIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

/** A chevron pointing up: fold it away. */
export function ChevronUpIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M4 10l4-4 4 4" />
    </svg>
  );
}

/** A microphone: talk to Pyre Agent instead of typing. */
export function MicIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M8 1.75a2 2 0 0 0-2 2V8a2 2 0 0 0 4 0V3.75a2 2 0 0 0-2-2ZM3.75 7.5V8a4.25 4.25 0 0 0 8.5 0v-.5M8 12.25v2M5.75 14.25h4.5" />
    </svg>
  );
}

/** A triangle pointing right: play, read this aloud. */
export function PlayIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M5 3.25v9.5l7.5-4.75L5 3.25Z" />
    </svg>
  );
}

/** Two upright bars: pause it. */
export function PauseIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth={2} />
    </svg>
  );
}

/** A bar and a triangle: carry on after a pause (PlayIcon alone is "run it now"). */
export function ResumeIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3.5 3.5v9" strokeWidth={2} />
      <path d="M6.75 3.5v9l6.5-4.5-6.5-4.5Z" />
    </svg>
  );
}

/** A microphone crossed out: the microphone is muted. */
export function MicOffIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6 6v2a2 2 0 0 0 3.2 1.6M10 7.25v-3.5a2 2 0 0 0-3.7-1.05M3.75 7.5V8a4.25 4.25 0 0 0 6.9 3.3M12.25 7.5V8c0 .5-.1 1-.25 1.4M8 12.25v2M5.75 14.25h4.5M2.25 2.25l11.5 11.5" />
    </svg>
  );
}

/** A loudspeaker with sound coming out: answers are said aloud. */
export function SpeakerIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 6.25h2L8 3.5v9L4.5 9.75h-2v-3.5ZM10.5 6a2.75 2.75 0 0 1 0 4M12.25 4.25a5.25 5.25 0 0 1 0 7.5" />
    </svg>
  );
}

/** A loudspeaker crossed out: answers are text only. */
export function SpeakerOffIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 6.25h2L8 3.5v9L4.5 9.75h-2v-3.5ZM10.75 6.25l3 3.5M13.75 6.25l-3 3.5" />
    </svg>
  );
}

/** A speech bubble: talk it over. */
export function SpeechIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5v-2.5a1.5 1.5 0 0 1-1.5-1.5V4Z" />
    </svg>
  );
}

/** An empty circle: open, nothing decided. */
export function CircleIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="5.5" />
    </svg>
  );
}

/** A circle with a dot: to do. */
export function CircleDotIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="1.75" fill="currentColor" />
    </svg>
  );
}

/** A circle with a tick: resolved. */
export function CircleCheckIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M5.5 8.25l1.75 1.75 3.25-3.5" />
    </svg>
  );
}

/** A closed padlock: kept to the admins. */
export function LockIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

/** An open padlock: shared. */
export function UnlockIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7" />
    </svg>
  );
}

/** A camera: take a photo. */
export function CameraIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 5.5h2.25l1-1.5h4.5l1 1.5h2.25v7h-11v-7Z" />
      <circle cx="8" cy="8.75" r="2" />
    </svg>
  );
}

/** A picture in a frame: add photos or video from the library. */
export function ImageIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <circle cx="6" cy="6.5" r="1" />
      <path d="M2.5 11l3-3 2.5 2.5 2-2 3.5 3.5" />
    </svg>
  );
}

/** One person: their profile. */
export function PersonIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="8" cy="5.2" r="2.7" />
      <path d="M2.8 13.5c.4-2.6 2.5-4 5.2-4s4.8 1.4 5.2 4" />
    </svg>
  );
}

/** A person with an X: take people off. */
export function PersonXIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6 7.5A2.25 2.25 0 1 0 6 3a2.25 2.25 0 0 0 0 4.5ZM1.75 13c0-2.2 1.9-3.5 4.25-3.5s4.25 1.3 4.25 3.5M11 5.5l3 3M14 5.5l-3 3" />
    </svg>
  );
}

/** A page with a folded corner and lines on it: the artifacts the assistant has built. */
export function ArtifactIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M9.5 2h-5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5l-3-3Z" />
      <path d="M9.5 2v3h3M6 8.5h4M6 11h4" />
    </svg>
  );
}

/** A frame with rising bars: a dashboard artifact. */
export function DashboardIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="2.5" width="12" height="11" rx="1" />
      <path d="M5 11V8.5M8 11V6M11 11V7.5" />
    </svg>
  );
}

/** A browser window: a page artifact (neither a dashboard nor a document). */
export function WindowIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="2.5" width="12" height="11" rx="1" />
      <path d="M2 5.5h12M4 4h.01M5.75 4h.01" />
    </svg>
  );
}

/** A list with a mark beside each line: the log of everyone's questions. */
export function LogIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M6 4h7.5M6 8h7.5M6 12h7.5" />
      <path d="M2.5 4h.5M2.5 8h.5M2.5 12h.5" strokeWidth={2} />
    </svg>
  );
}

/** Three sliders: change the details. */
export function SlidersIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 8h2M7.5 8h6M2.5 11.5h6M11.5 11.5h2" />
      <circle cx="10" cy="4.5" r="1.5" />
      <circle cx="6" cy="8" r="1.5" />
      <circle cx="10" cy="11.5" r="1.5" />
    </svg>
  );
}

/** A plus: start a new chat. */
export function PlusIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

/** A folder with a plus: add a section. */
export function FolderPlusIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2 12.5v-9h4l1.5 2H14v7z" />
      <path d="M8 7.3v3.4M6.3 9h3.4" />
    </svg>
  );
}

/** A floppy disk: save. */
export function SaveIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 2.5h8.5l2.5 2.5v8.5h-11z" />
      <path d="M5 2.5v3.5h5V2.5M4.5 13.5V9h7v4.5" />
    </svg>
  );
}

/** A magnifying glass: search the conversations. */
export function SearchIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </svg>
  );
}

/** An envelope: emails. */
export function MailIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="3.5" width="12" height="9" rx="1.2" />
      <path d="m2.5 4.5 5.5 4.2 5.5-4.2" />
    </svg>
  );
}

/** Two stops on a winding way: journeys. */
export function JourneyIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <circle cx="4" cy="12" r="1.7" />
      <circle cx="12" cy="4" r="1.7" />
      <path d="M5.7 12h4.8a2 2 0 0 0 0-4h-5a2 2 0 0 1 0-4h4.8" />
    </svg>
  );
}

/** A clock with an arrow turning back: what has happened so far. */
export function HistoryIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.7 8a5.3 5.3 0 1 0 1.7-3.9" />
      <path d="M2.7 3v2.7h2.7" />
      <path d="M8 5.3V8l2 1.3" />
    </svg>
  );
}

/** A storage box: put it away without deleting it. */
export function ArchiveIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="3" width="12" height="3" rx="1" />
      <path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" />
    </svg>
  );
}

/** The box with an arrow coming up out of it: bring it back. */
export function RestoreIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M3 8v4.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V8" />
      <path d="M8 10.5V2.5M5 5.5l3-3 3 3" />
    </svg>
  );
}

/** A bookmark: keep this. */
export function BookmarkIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M4 2.5h8v11L8 10.5l-4 3z" />
    </svg>
  );
}

/** A pushpin: keep it on the home page, or at the top of a list. */
export function PinIcon({
  className = 'h-4 w-4',
  filled = false,
}: IconProps & { filled?: boolean }) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M5.5 2h5M6.5 2v4L4 8.5h8L9.5 6V2M8 8.5V14" />
      {filled && <path d="M6.5 2.5h3V6l2 2h-7l2-2z" fill="currentColor" />}
    </svg>
  );
}

/** Two arrows chasing round a circle: read it again. */
export function RefreshIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M13 8a5 5 0 0 1-8.7 3.4M3 8a5 5 0 0 1 8.7-3.4" />
      <path d="M11.8 2v2.7H9.1M4.2 14v-2.7h2.7" />
    </svg>
  );
}

/** A window with a side panel: the conversation history. */
export function SidebarIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M6 3v10" />
    </svg>
  );
}

/** Columns of cards: a board drawn as a board. */
export function BoardIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="2.5" width="4.5" height="11" rx="1" />
      <rect x="9.5" y="2.5" width="4.5" height="7" rx="1" />
    </svg>
  );
}

/** A calendar page: a date, or a board drawn as a month. */
export function CalendarIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <rect x="2" y="3" width="12" height="11" rx="1.5" />
      <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
    </svg>
  );
}

/** A bell: a reminder that goes off at a set time. */
export function ReminderIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1.5H3z" />
      <path d="M6.5 14.5a1.5 1.5 0 0 0 3 0" />
    </svg>
  );
}

/** A label over an empty field: a form to fill in. */
export function FormIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg {...base} aria-hidden="true" className={className}>
      <path d="M2.5 2.5h5M2.5 13.5h3" />
      <rect x="2" y="5.5" width="12" height="5" rx="1" />
    </svg>
  );
}
