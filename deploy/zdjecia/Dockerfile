FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
# Sam proces zdjęć, bez zależności, panelu i bazy.
COPY src/zdjecia-publiczne/serwer.js ./serwer.mjs
USER 1000:1000
EXPOSE 3002
CMD ["node", "/app/serwer.mjs"]
