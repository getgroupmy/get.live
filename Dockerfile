FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY app.js server.mjs index.html ./
RUN mkdir /data /media && chown node:node /data /media
ENV BIND=0.0.0.0 DATA=/data MEDIA=/media
USER node
EXPOSE 8170
CMD ["node","server.mjs"]
