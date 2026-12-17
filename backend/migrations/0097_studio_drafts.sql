CREATE TABLE studio_drafts (
    id bigserial PRIMARY KEY,
    created_at timestamptz,
    updated_at timestamptz,
    deleted_at timestamptz,
    user_id bigint NOT NULL,
    title varchar(120) NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    data jsonb NOT NULL
);

CREATE INDEX idx_studio_drafts_user_id ON studio_drafts (user_id);
CREATE INDEX idx_studio_drafts_deleted_at ON studio_drafts (deleted_at);
