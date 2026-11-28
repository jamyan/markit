FROM postgres:17-alpine
RUN install -d -o postgres -g postgres -m 0700 /backups
COPY --chmod=755 *.sh /usr/local/bin/
USER postgres
ENTRYPOINT []
CMD ["backup-loop.sh"]
