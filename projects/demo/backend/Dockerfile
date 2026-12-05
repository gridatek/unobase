# Build context: repository root (see projects/demo/compose.yaml).

FROM eclipse-temurin:25-jdk AS build
WORKDIR /workspace
COPY mvnw pom.xml ./
COPY .mvn .mvn
COPY framework/backend-java framework/backend-java
COPY framework/spec framework/spec
COPY projects/demo/backend projects/demo/backend
RUN sh ./mvnw -B -q -pl projects/demo/backend -am package -DskipTests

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
ENV UNOBASE_MODE=prod \
    SERVER_PORT=8080 \
    UNOBASE_DB_LOCATION=/app/db \
    UNOBASE_API_LOCATION=/app/api \
    STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=20s --retries=40 \
    CMD curl -fsS http://localhost:8080/actuator/health || exit 1
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
