FROM getlago/api:v1.57.0@sha256:df08b9a34c346293da6cb60e1c22264455691324bee9defe30752ffd4c2be920
USER root
COPY unihub-api.patch /tmp/unihub-api.patch
RUN cd /app && git apply --check /tmp/unihub-api.patch && git apply /tmp/unihub-api.patch && rm /tmp/unihub-api.patch
COPY unihub-instance-admin.patch /tmp/unihub-instance-admin.patch
RUN cd /app && git apply --check /tmp/unihub-instance-admin.patch && git apply /tmp/unihub-instance-admin.patch && rm /tmp/unihub-instance-admin.patch
USER nonroot
