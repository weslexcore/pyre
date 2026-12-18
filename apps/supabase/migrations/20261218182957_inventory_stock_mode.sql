-- Inventory items whose stock is a running tally rather than a number read off
-- the shelf. Towels are the case: bags come back from the laundry and are
-- counted in (so many accepted, so many backup), and the dirty ones are pulled
-- out through the day. A shift note about them says what came in and what went
-- out, not how many are on hand, and each of those has to land on the stock as
-- it stands when an admin approves it.
--
-- stock_mode says which way an item's notes read. 'counted' (every item until
-- now) means a number in a note is a count on hand. 'running' means the
-- suggestion agents read bag-intake numbers as additions and used numbers as
-- subtractions; a plain "34 in stock" is still a hard count on either.
--
-- A running item may also dip below zero: when the note that took towels out
-- is approved before the note that brought them in, the stock is short until
-- the second approval lands, and then it is right. So the lower bound on
-- in_stock moves from 0 to -100000, here and on the history rows that record
-- the stock after each change. The app only lets an approved change on a
-- running item go below zero; counts typed by hand stay 0 or more.

alter table public.inventory
  add column stock_mode text not null default 'counted'
    check (stock_mode in ('counted', 'running'));

comment on column public.inventory.stock_mode is
  'How shift notes report this item: counted = a number on hand; running = what came in and went out (a running tally, which may dip below zero between approvals).';

alter table public.inventory
  drop constraint inventory_in_stock_check;
alter table public.inventory
  add constraint inventory_in_stock_check
    check (in_stock >= -100000 and in_stock <= 100000);

alter table public.inventory_history
  drop constraint inventory_history_in_stock_check;
alter table public.inventory_history
  add constraint inventory_history_in_stock_check
    check (in_stock >= -100000 and in_stock <= 100000);
