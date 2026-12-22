// The schedule's way through time: back one week or month, to the current one,
// and on one. Shared by the board and the Calendar tab.

import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { iconButtonClass } from '@/components/admin/ui';

export function PeriodNav({
  unit,
  onPrevious,
  onCurrent,
  onNext,
}: {
  unit: 'week' | 'month';
  onPrevious: () => void;
  onCurrent: () => void;
  onNext: () => void;
}) {
  const steps = [
    { label: `Previous ${unit}`, Icon: ChevronLeftIcon, onClick: onPrevious },
    { label: `This ${unit}`, Icon: CalendarIcon, onClick: onCurrent },
    { label: `Next ${unit}`, Icon: ChevronRightIcon, onClick: onNext },
  ];
  return (
    <div className="flex shrink-0 gap-2">
      {steps.map(({ label, Icon, onClick }) => (
        <IconTip key={label} label={label}>
          <button type="button" className={iconButtonClass} aria-label={label} onClick={onClick}>
            <Icon />
          </button>
        </IconTip>
      ))}
    </div>
  );
}
