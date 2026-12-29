-- How much of each Pyre Agent model call's input came from the prompt cache.
-- Cached input is a small fraction of the price of new input, and writing the
-- cache costs more than plain input, so input_tokens alone does not explain a
-- call's cost. With these two, a change meant to save tokens (a shorter
-- prompt, fewer tools, summarizing long chats sooner) can be measured.

alter table public.knowledge_model_calls
  add column cache_read_tokens integer
    check (cache_read_tokens is null or cache_read_tokens >= 0),
  add column cache_write_tokens integer
    check (cache_write_tokens is null or cache_write_tokens >= 0);

comment on column public.knowledge_model_calls.cache_read_tokens is
  'The part of input_tokens read from the prompt cache. Null when it was not reported, and on calls from before this was kept.';
comment on column public.knowledge_model_calls.cache_write_tokens is
  'The part of input_tokens written to the prompt cache. Null when it was not reported, and on calls from before this was kept.';
