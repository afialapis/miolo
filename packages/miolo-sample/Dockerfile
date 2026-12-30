FROM node:24-alpine

# Create app and log directories owned by the non-root node user
RUN mkdir -p /miolo-sample /miolo-sample/node_modules /var/log/afialapis \
  && touch /var/log/afialapis/miolo-sample.log \
  && chown -R node:node /miolo-sample /var/log/afialapis /var/log/afialapis/miolo-sample.log

# Workdir
WORKDIR /miolo-sample

# Drop root privileges
USER node

# Expose ports
EXPOSE 8001
