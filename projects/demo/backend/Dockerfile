# Build context: repository root (see projects/demo/compose.yaml).

# Maven comes with the image, at the version of .mvn/wrapper/maven-wrapper.properties: the build doesn't download
# Maven itself from Maven Central, which can refuse it (HTTP 429, too many requests). Dependencies still come from
# Maven Central, with retries; the cache mount keeps them between local builds.
FROM maven:3.9.16-eclipse-temurin-25 AS build
WORKDIR /workspace
COPY pom.xml ./
COPY framework/backend-java framework/backend-java
COPY framework/spec framework/spec
COPY framework/sql framework/sql
COPY projects/demo/backend projects/demo/backend
# Not through the root pom's modules: they list every project, and only this one is copied.
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -N install \
    && mvn -B -q -f framework/backend-java/pom.xml install -DskipTests \
    && mvn -B -q -f projects/demo/backend/pom.xml package -DskipTests

FROM eclipse-temurin:25-jre
# User id 10001, the same as the Node image: both can share the storage volume (docs/backend-node.md).
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && apt-get clean \
    && useradd --system --uid 10001 --create-home app
WORKDIR /app
COPY --from=build /workspace/projects/demo/backend/target/demo-backend.jar app.jar
COPY projects/demo/db db
COPY projects/demo/api api
RUN mkdir -p /app/data/storage && chown -R app /app/data
ENV UB_DEV_MODE=false \
    SERVER_PORT=8080 \
    UB_DB_LOCATION=/app/db \
    UB_API_LOCATION=/app/api \
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=20s --retries=40 \
    CMD curl -fsS http://localhost:8080/actuator/health || exit 1
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
