FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app
# Sam proces zdjęć, bez zależności, panelu i bazy.
COPY src/zdjecia-publiczne/serwer.js ./serwer.mjs
USER 1000:1000
EXPOSE 3002
CMD ["node", "/app/serwer.mjs"]
