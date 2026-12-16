FROM nginx:1.27-alpine
RUN rm -f /etc/nginx/conf.d/default.conf
COPY deploy/nginx.conf.template /etc/nginx/viewer.conf.template
COPY deploy/entrypoint.sh /entrypoint.sh
RUN sed -i "s/\r$//" /entrypoint.sh && chmod +x /entrypoint.sh
COPY public/ /usr/share/nginx/html/
ENTRYPOINT ["/entrypoint.sh"]
