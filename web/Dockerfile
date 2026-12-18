# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM oven/bun:1.3 AS build

WORKDIR /app
COPY package.json bun.lock ./
COPY patches ./patches
ARG NPM_REGISTRY=
RUN if [ -n "$NPM_REGISTRY" ]; then \
      bun install --frozen-lockfile --registry "$NPM_REGISTRY"; \
    else bun install --frozen-lockfile; fi

COPY . .
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN bun run build

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
