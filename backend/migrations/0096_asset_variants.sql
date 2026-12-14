CREATE TABLE asset_variants (
    id bigserial PRIMARY KEY,
    asset_id bigint NOT NULL,
    variant varchar(16) NOT NULL,
    status varchar(16) NOT NULL,
    storage_id bigint NOT NULL,
    storage_key varchar(512) NOT NULL DEFAULT '',
    attempts bigint NOT NULL DEFAULT 0,
    last_error varchar(512) NOT NULL DEFAULT '',
    next_attempt_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz
);

CREATE UNIQUE INDEX uk_asset_variant ON asset_variants (asset_id, variant);
CREATE INDEX idx_asset_variants_status ON asset_variants (status);
CREATE INDEX idx_asset_variants_storage_id ON asset_variants (storage_id);
