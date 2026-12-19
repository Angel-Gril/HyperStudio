CREATE TABLE studio_asset_shots (
    id bigserial PRIMARY KEY,
    created_at timestamptz,
    updated_at timestamptz,
    deleted_at timestamptz,
    user_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    shot_index bigint NOT NULL,
    in_ms bigint NOT NULL,
    out_ms bigint NOT NULL,
    shot_type varchar(32) NOT NULL DEFAULT '',
    subject varchar(120) NOT NULL DEFAULT '',
    mood varchar(64) NOT NULL DEFAULT '',
    summary varchar(500) NOT NULL DEFAULT '',
    tags jsonb NOT NULL
);

CREATE INDEX idx_studio_asset_shots_deleted_at ON studio_asset_shots (deleted_at);
CREATE INDEX idx_studio_asset_shots_user_id ON studio_asset_shots (user_id);
CREATE INDEX idx_studio_asset_shots_asset_id ON studio_asset_shots (asset_id);
