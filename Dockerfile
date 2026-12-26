# syntax=docker/dockerfile:1

# 1) 운영 의존성만 설치
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 2) 전체 의존성으로 타입체크·테스트 (실패하면 빌드 중단)
FROM node:22-slim AS check
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN npm run typecheck && npm test

# 3) 최종 이미지: 운영 의존성 + 소스만
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# check 단계가 통과해야 이미지가 만들어지도록 의존성을 건다
COPY --from=check /app/package.json /tmp/.check-ok
USER node
EXPOSE 3000
CMD ["npm", "start"]
