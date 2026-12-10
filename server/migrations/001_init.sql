CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    github_id BIGINT UNIQUE NOT NULL,
    login TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    id TEXT PRIMARY KEY,  -- sha256 of the cookie value, never the value itself
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE endpoints (
   id BIGSERIAL PRIMARY KEY,
   token TEXT UNIQUE NOT NULL,
   owner_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
   creator_ip TEXT,
   created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
   expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX endpoints_expires_idx ON endpoints (expires_at);
CREATE INDEX endpoints_owner_idx ON endpoints (owner_id);

CREATE TABLE captured_requests (
   id BIGSERIAL PRIMARY KEY,
   endpoint_id BIGINT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
   method TEXT NOT NULL,
   path TEXT NOT NULL,
   query JSONB NOT NULL DEFAULT '{}',
   headers JSONB NOT NULL DEFAULT '{}',
   body BYTEA NOT NULL DEFAULT ''::bytea,
   content_type TEXT,
   source_ip TEXT,
   received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX captured_feed_idx ON captured_requests (endpoint_id, id DESC);