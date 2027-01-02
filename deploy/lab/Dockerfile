# The `keryx` image of `keryx lab`. Built on the operator's computer by `keryx lab up`; the build context holds only
# files of the installed keryx package, never the project.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS node
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git less libatomic1 procps ripgrep \
  && rm -rf /var/lib/apt/lists/*
# Node, npm and pnpm for the projects in the lab: most of them run their tests with node.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && npm install --global --ignore-scripts --no-audit --no-fund pnpm@12.31.0 \
  && rm -rf /root/.npm
WORKDIR /opt/keryx
COPY keryx/package.json ./
RUN bun install --production --ignore-scripts
COPY keryx/ ./
COPY probe.sh /opt/keryx-lab/probe.sh
# Docker copies the owner of these folders to a new volume, so the unprivileged user can write there.
RUN chmod 755 dist/cli.js /opt/keryx-lab/probe.sh \
  && ln -s /opt/keryx/dist/cli.js /usr/local/bin/keryx \
  && mkdir -p /work /home/lab /deps \
  && chown 10001:10001 /work /home/lab /deps
USER 10001:10001
ENV HOME=/home/lab
WORKDIR /work
ENTRYPOINT []
CMD ["sleep", "infinity"]
