-- PLA-52: allow logged-out coaches (anon) to watch the public football play feed
-- (TikTok-style first open: browse and swipe before signing in).
-- feed_pool, feed_plays, and play_like_counts contain zero user IDs or PII.
grant execute on function public.feed_pool(integer) to anon;
grant execute on function public.feed_plays(integer) to anon;
grant execute on function public.feed_like_counts(text[]) to anon;
grant select on public.play_like_counts to anon;
