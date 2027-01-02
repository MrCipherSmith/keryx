# The `keryx` image of `keryx lab`. Built on the operator's computer by `keryx lab up`; the build context holds only
# files of the installed keryx package, never the project.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git less procps ripgrep \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/keryx
COPY keryx/package.json ./
RUN bun install --production --ignore-scripts
COPY keryx/ ./
COPY probe.sh /opt/keryx-lab/probe.sh
# Docker copies the owner of these folders to a new volume, so the unprivileged user can write there.
RUN chmod 755 dist/cli.js /opt/keryx-lab/probe.sh \
  && ln -s /opt/keryx/dist/cli.js /usr/local/bin/keryx \
  && mkdir -p /work /home/lab \
  && chown 10001:10001 /work /home/lab
USER 10001:10001
ENV HOME=/home/lab
WORKDIR /work
ENTRYPOINT []
CMD ["sleep", "infinity"]
