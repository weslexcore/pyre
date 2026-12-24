// Bringing something from a page into a chat with Pyre Agent: "Chat about
// this" on a suggestion card (or Chat on an artifact, a newsletter or a
// journey) opens the chat window on a new conversation with that attached, so
// the person can say what should change without leaving the page they are on.
//
// The page and the chat are separate islands, so they meet here. The card
// leaves a seed and announces it; the dock (PyreAgentDock) opens its window,
// and the chat inside (SopAsk) takes the seed — at once when it is already
// mounted, or as it mounts, which is why the seed waits rather than riding on
// the event. Whether there is a chat to open at all is the dock's to say: it
// is only rendered for people who hold the Pyre Agent page.
//
// The launcher asks the same way for a new conversation (press and hold): it
// leaves a request for one, which the chat takes as it would a seed. A plain
// tap leaves nothing, and the chat opens on whatever conversation was open.
//
// When the agent takes the person to a page from the full chat page
// (lib/pyre-agent/open-page), the layout asks the same way for the window to
// open beside the page they land on, leaving nothing: the conversation that
// was open carries on in it.
//
// Voice chat crosses from one chat to the other the same way: the one being
// left says it was on (carryVoice), and the one that takes over turns it on.
//
// The other direction is the same idea: when the agent has finished a turn in
// a conversation about a suggestion it may have revised it, and the lists
// that draw that suggestion re-read it. So do the newsletter and journey
// editors, since approving a suggestion in the chat may have changed what they show.
//
// State sits on window, not in the module: islands are bundled apart, and a
// copy of this module each would never see the other's seed. Client-only.

import { useSyncExternalStore } from 'react';

/** What a chat is opened about. */
export interface ChatSeed {
  suggestionIds: string[];
  /** An artifact the conversation is about ("Chat" on an artifact): the agent reads it first. */
  artifactId?: string;
  /** A newsletter issue the conversation is about ("Chat" on it). */
  newsletterId?: string;
  /** An email journey the conversation is about ("Chat" on it). */
  journeyId?: string;
  /** One line naming it, shown over the composer ("New task: Replace the filter"). */
  label: string;
}

const OPEN_EVENT = 'pyre-agent:open';
const HOST_EVENT = 'pyre-agent:host';
const CHANGED_EVENT = 'pyre:suggestions-changed';

/** Voice chat on its way from the chat being left to the one taking over. */
export interface CarriedVoice {
  muted: boolean;
  /** An answer was still being written, so it has yet to be said. */
  answering: boolean;
}

/** A hand-over nobody took by then is void: the microphone does not open out of nowhere later. */
const CARRY_MS = 20_000;

interface Shared {
  seed: ChatSeed | null;
  voice?: (CarriedVoice & { at: number }) | null;
  /** The window was opened for a new conversation, and no chat has started it yet. */
  fresh?: boolean;
  hosts: number;
}

function shared(): Shared {
  const holder = window as unknown as { __pyreAgentChat?: Shared };
  holder.__pyreAgentChat ??= { seed: null, hosts: 0 };
  return holder.__pyreAgentChat;
}

/** The dock says it is here (and, on unmount, that it has gone). */
export function registerChatHost(): () => void {
  shared().hosts += 1;
  window.dispatchEvent(new Event(HOST_EVENT));
  return () => {
    shared().hosts -= 1;
    window.dispatchEvent(new Event(HOST_EVENT));
  };
}

function subscribeHosts(onChange: () => void): () => void {
  window.addEventListener(HOST_EVENT, onChange);
  return () => window.removeEventListener(HOST_EVENT, onChange);
}

/** Whether this person has a Pyre Agent chat to open. False on the server and until the dock mounts. */
export function useAgentChatAvailable(): boolean {
  return useSyncExternalStore(
    subscribeHosts,
    () => shared().hosts > 0,
    () => false
  );
}

/** Open the chat window on a new conversation about this. */
export function openAgentChat(seed: ChatSeed): void {
  shared().seed = seed;
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Open the chat window on a new conversation, leaving the one that was open in the history. */
export function openNewAgentChat(): void {
  shared().fresh = true;
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Open the chat window on the conversation that was open, as a tap on the launcher does. */
export function showAgentChat(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Whether a new conversation was asked for and not started yet; asking takes the request. */
export function takeNewChatRequest(): boolean {
  const state = shared();
  const fresh = state.fresh === true;
  state.fresh = false;
  return fresh;
}

/** The chat being left had voice chat on: the next one to open carries it on. Null takes that back. */
export function carryVoice(voice: CarriedVoice | null): void {
  shared().voice = voice && { ...voice, at: Date.now() };
}

/** Voice chat waiting to be carried on, left in place. */
export function peekCarriedVoice(): CarriedVoice | null {
  const { voice } = shared();
  return voice && Date.now() - voice.at < CARRY_MS ? voice : null;
}

/** Voice chat waiting to be carried on, taken: the chat that calls this turns it on. */
export function takeCarriedVoice(): CarriedVoice | null {
  const voice = peekCarriedVoice();
  shared().voice = null;
  return voice;
}

/** A seed nobody has taken yet, left in place. */
export function peekSeed(): ChatSeed | null {
  return shared().seed;
}

/** The waiting seed, taken: the chat that calls this owns it. */
export function takeSeed(): ChatSeed | null {
  const state = shared();
  const seed = state.seed;
  state.seed = null;
  return seed;
}

export function onChatOpen(listener: () => void): () => void {
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

/** Suggestions may have been revised or applied: whoever draws them, or what they change, should read again. */
export function announceSuggestionsChanged(): void {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export function onSuggestionsChanged(listener: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, listener);
  return () => window.removeEventListener(CHANGED_EVENT, listener);
}
