-- An approximate nearest-neighbour index. At this size Postgres still scans (and
-- a scan is exact); the index starts to matter at many thousands of passages.
-- Row-level security filters after the index, so searches also set
-- hnsw.iterative_scan, or a small company could get fewer rows than it has.
CREATE INDEX policy_passages_by_meaning ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops);
