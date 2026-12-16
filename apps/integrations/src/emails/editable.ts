import type { ReactNode } from 'react';
import type { EmailPropsByTemplate, EmailTemplateKey } from './types';

// What a coded template moved into the database (lib/email/templates) adds
// to its registry entry: the field values its stored words are filled from,
// computed from the send's props, and the coded sections ("slots") it keeps.
// Each lives next to the component it came from, which stays the fallback
// for a missing or broken row. The field names and labels the editor offers
// are lib/email/templates/catalog (a test keeps the two in step).

export interface EditableTemplate<K extends EmailTemplateKey> {
  /** Every field in the catalog, as text ('' when it has no value). */
  values: (props: EmailPropsByTemplate[K]) => Record<string, string>;
  /** Each slot the catalog names, rendered from the props. */
  slots?: Record<string, (props: EmailPropsByTemplate[K]) => ReactNode>;
  /** The background when the stored one is "auto" (catalog autoBackground). */
  background?: (props: EmailPropsByTemplate[K]) => string;
}

/** A yes/no field: "yes" or empty, so {{#if}} reads it. */
export const yes = (value: unknown): string => (value ? 'yes' : '');

/** A value as text; null and undefined are empty. */
export const str = (value: string | number | null | undefined): string =>
  value === null || value === undefined ? '' : String(value);
