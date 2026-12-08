-- Search by meaning (step 8). Policy passages and product descriptions, with
-- their embeddings, under the same forced row-level security as everything else.
-- The 1024 is the length of a bge-m3 vector.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.policy_documents (
  org_id      text NOT NULL CHECK (org_id <> ''),
  document_id uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (name <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id),
  UNIQUE (org_id, name)
);

-- One row per rule. line is its line in the source file, for the citation.
CREATE TABLE public.policy_passages (
  org_id      text NOT NULL CHECK (org_id <> ''),
  document_id uuid NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', target);
  END LOOP;
END $$;

-- add_policy_document replaces a document: it deletes the old passages.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents TO stockroom_app;
GRANT SELECT, INSERT, DELETE ON public.policy_passages TO stockroom_app;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM PUBLIC, stockroom_app, CURRENT_USER;

ALTER TABLE public.products
  ADD COLUMN description text,
  ADD COLUMN description_embedding vector(1024);

-- Every company that copied the sample data gets the descriptions. Forced RLS
-- would hide their rows from the owner, so it is lifted for this one statement.
-- The migration is one transaction and ALTER TABLE locks the table, so no other
-- session ever sees it lifted.
ALTER TABLE public.products NO FORCE ROW LEVEL SECURITY;
UPDATE public.products p SET description = d.description
FROM (VALUES
  ('Mango Squash 800 ml', 'Concentrated mango drink syrup to mix with cold water.'),
  ('Banaspati Ghee 5 kg', 'Hydrogenated vegetable fat in a large tin for frying and baking.'),
  ('Iodised Salt 800 g', 'Fine table salt with added iodine for everyday cooking.'),
  ('Red Chilli Powder 1 kg', 'Ground hot red pepper that adds heat to curries and snacks.'),
  ('White Sugar 50 kg', 'Refined sugar in a bulk sack for sweet shops and bakeries.'),
  ('Wheat Flour 20 kg', 'Whole wheat atta for making roti, naan and other bread.'),
  ('Black Tea 950 g', 'Strong loose leaf tea for making milk chai.'),
  ('Cooking Oil 5 L', 'Liquid vegetable oil in a can for deep and shallow frying.'),
  ('Basmati Rice 25 kg', 'Long grain aromatic rice for biryani and pulao.'),
  ('Box File', 'Hard cover file box with a lever clip for storing documents on a shelf.'),
  ('A4 Paper Ream', 'Five hundred sheets of white paper for printers and photocopiers.'),
  ('Printer Toner', 'Replacement black powder cartridge for laser printers.'),
  ('Ball Pen Box of 50', 'Fifty blue ink pens for daily writing and signing.'),
  ('Stapler', 'Hand tool that fastens sheets of paper together with metal pins.'),
  ('Register 200 Pages', 'Bound ruled notebook for keeping accounts and daily records.'),
  ('Whiteboard Marker Set', 'Erasable coloured markers for meeting rooms and classrooms.')
) AS d(name, description)
WHERE p.name = d.name;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
