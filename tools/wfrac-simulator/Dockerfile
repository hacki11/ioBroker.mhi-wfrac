FROM node:22-alpine
WORKDIR /simulator
COPY simulator.js protocol.js profiles.json ./
COPY public ./public
COPY --chown=node:node certs ./certs
USER node
ENV SIM_HOST=0.0.0.0
EXPOSE 51443 8080
CMD ["node", "simulator.js"]
