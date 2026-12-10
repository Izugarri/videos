FROM nginx:alpine
COPY . /usr/share/nginx/html
RUN sed -i 's/index  index.html index.htm;/try_files $uri $uri.html $uri\/ =404;/g' /etc/nginx/conf.d/default.conf
