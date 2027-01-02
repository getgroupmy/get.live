FROM node:24-bookworm-slim
# deb.debian.org can be unreachable from some networks. Any official mirror works.
ARG DEBIAN_HOST=deb.debian.org
RUN sed -i "s/deb.debian.org/$DEBIAN_HOST/" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN npm install --ignore-scripts --no-audit --no-fund hls.js@1.6.13 @simplewebauthn/server@13
COPY --chmod=0644 pool.mjs studio.mjs app.js accounts.mjs streams.mjs server.mjs index.html ./
RUN mkdir -p /data /media && chown node:node /data /media
ENV BIND=0.0.0.0 DATA=/data MEDIA=/media
USER node
EXPOSE 8170
CMD ["node","server.mjs"]
