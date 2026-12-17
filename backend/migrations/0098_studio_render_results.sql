CREATE TABLE studio_render_results (
    job_id bigint PRIMARY KEY,
    user_id bigint NOT NULL,
    canvas_id bigint NOT NULL,
    asset_id bigint NOT NULL
);

CREATE INDEX idx_studio_render_results_user_id ON studio_render_results (user_id);
