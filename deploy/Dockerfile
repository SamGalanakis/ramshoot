FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

COPY target/fly/ramshoot-server /usr/local/bin/ramshoot-server
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/ramshoot-entrypoint

USER 65534:65534
ENTRYPOINT ["/usr/local/bin/ramshoot-entrypoint"]
