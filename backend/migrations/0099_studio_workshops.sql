CREATE TABLE studio_library (
    id bigserial PRIMARY KEY,
    created_at timestamptz,
    updated_at timestamptz,
    deleted_at timestamptz,
    user_id bigint NOT NULL,
    kind varchar(24) NOT NULL,
    title varchar(120) NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    data jsonb NOT NULL
);
CREATE INDEX idx_studio_library_deleted_at ON studio_library (deleted_at);
CREATE INDEX idx_studio_library_user_id ON studio_library (user_id);

CREATE TABLE studio_orders (
    id bigserial PRIMARY KEY,
    created_at timestamptz,
    updated_at timestamptz,
    deleted_at timestamptz,
    user_id bigint NOT NULL,
    batch varchar(48) NOT NULL,
    at timestamptz NOT NULL,
    status varchar(16) NOT NULL,
    message text,
    feishu boolean,
    sync text,
    request jsonb NOT NULL,
    result jsonb,
    storage_id bigint,
    archive_key text,
    archive_size bigint
);
CREATE INDEX idx_studio_orders_deleted_at ON studio_orders (deleted_at);
CREATE INDEX idx_studio_orders_user_id ON studio_orders (user_id);
CREATE INDEX idx_studio_orders_batch ON studio_orders (batch);
