# SkillSkirmish sandbox: Java 21 environment with Maven and Gradle
FROM maven:3.9-eclipse-temurin-21 AS maven
FROM gradle:9-jdk21 AS gradle

FROM eclipse-temurin:21-jdk
COPY --from=maven /usr/share/maven /opt/maven
COPY --from=gradle /opt/gradle /opt/gradle

RUN apt-get update \
 && apt-get install -y --no-install-recommends git procps curl \
 && rm -rf /var/lib/apt/lists/*

# Dependencies are cached in the project folder, so they survive container restarts.
# user.home: the sandbox user may have no entry in /etc/passwd, and then Java can't find a home folder.
ENV PATH=/opt/maven/bin:/opt/gradle/bin:$PATH \
    MAVEN_OPTS="-Duser.home=/tmp/home -Dmaven.repo.local=/workspace/.cache/m2" \
    GRADLE_USER_HOME=/workspace/.cache/gradle \
    HOME=/tmp/home

RUN mkdir -p /tmp/home && chmod 1777 /tmp/home
WORKDIR /workspace
CMD ["sleep", "infinity"]
