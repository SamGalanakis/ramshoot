FROM ubuntu:24.04

COPY target/fly/ramshoot-server /usr/local/bin/ramshoot-server
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/ramshoot-entrypoint

USER 65534:65534
ENTRYPOINT ["/usr/local/bin/ramshoot-entrypoint"]
