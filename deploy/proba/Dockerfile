# Piaskownica oms-proba (PRZ-072): obraz z SAMYMI zależnościami. Kod nie jest w obrazie — kontener
# montuje go z ${K}/kod i przeładowuje się sam (node --watch), więc zmiana kodu
# nie wymaga budowania. Przebudowa tylko po zmianie package-lock.json (proba.ps1 status to wykrywa).
# Kontekst budowania: katalog kod/ na NAS-ie. Obraz bazowy ten sam co u klienta (deploy/klient/Dockerfile).
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ENV TZ=UTC NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --maxsockets=4 --fetch-retries=5 --fetch-retry-mintimeout=1000 --fetch-retry-maxtimeout=30000 --fetch-timeout=300000 \
  && npm cache clean --force \
  && sha256sum package-lock.json | cut -d' ' -f1 > /app/zaleznosci.sha256
ARG PROBA_UID=1029:100
USER ${PROBA_UID}
CMD ["node", "--version"]
