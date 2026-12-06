# The release's musl binaries, so no JS runtime: CI copies each into a build context as
# <arch>/dcx, `docker build -f Dockerfile <context>`.
FROM alpine:3.25

# the musl binaries link libstdc++ dynamically
RUN apk add --no-cache libstdc++ libgcc \
  && adduser -D -u 10001 dcx

ARG TARGETARCH
COPY --chmod=755 ${TARGETARCH}/dcx /usr/local/bin/dcx

USER dcx
WORKDIR /work
ENTRYPOINT ["dcx"]
CMD ["check"]
