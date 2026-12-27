// The X that closes a dialog or panel. The word stays as its accessible name
// and its title, so it reads and is found the same as a labelled button.
import type { ComponentProps } from 'react';
import { CloseIcon } from './ChatIcons';
import { iconButtonClass } from './ui';

export function CloseButton({
  className = '',
  ...props
}: Omit<ComponentProps<'button'>, 'children' | 'type'>) {
  return (
    <button
      type="button"
      aria-label="Close"
      title="Close"
      {...props}
      className={`${iconButtonClass} shrink-0 ${className}`}
    >
      <CloseIcon />
    </button>
  );
}
