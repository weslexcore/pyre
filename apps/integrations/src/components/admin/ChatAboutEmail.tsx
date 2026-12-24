// "Chat" on a newsletter or a journey, as on an artifact: opens a new
// conversation with Pyre Agent about it, to ask about it or have it changed.
// The agent suggests a change; the person approves it on its card in the chat,
// and the page the button is on reads it again.

import { useState } from 'react';
import { type ChatSeed, openAgentChat, useAgentChatAvailable } from '@/lib/pyre-agent/open-chat';
import { SpeechIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { iconButtonClass } from './ui';

export function ChatAboutEmail({
  about,
  label,
  name,
  canChange = true,
  blocked,
  before,
}: {
  about: Pick<ChatSeed, 'newsletterId' | 'journeyId'>;
  /** The line over the composer: "Newsletter: December at Pyre". */
  label: string;
  /** Names it for screen readers where there are several, in a list. */
  name?: string;
  /** False for a newsletter that has gone out or an archived journey: only to talk about. */
  canChange?: boolean;
  /** Why the chat can't open yet. */
  blocked?: string;
  /** Run first (saving what is on screen); false keeps the chat shut. */
  before?: () => Promise<boolean>;
}) {
  const available = useAgentChatAvailable();
  const [busy, setBusy] = useState(false);
  if (!available) return null;

  const chat = async () => {
    setBusy(true);
    try {
      if (before && !(await before())) return;
      openAgentChat({ suggestionIds: [], ...about, label });
    } finally {
      setBusy(false);
    }
  };

  return (
    <IconTip
      label={
        blocked ??
        (canChange
          ? 'Chat with Pyre Agent about it, or have it changed'
          : 'Chat with Pyre Agent about it')
      }
    >
      <button
        type="button"
        className={iconButtonClass}
        aria-label={name ? `Chat about ${name}` : 'Chat'}
        disabled={busy || blocked !== undefined}
        onClick={() => void chat()}
      >
        <SpeechIcon />
      </button>
    </IconTip>
  );
}
