FROM oven/bun:1-alpine AS base
WORKDIR /app

# Install dependencies into a temp directory to cache them
FROM base AS install
RUN mkdir -p /temp/dev
COPY package.json bun.lock /temp/dev/
RUN cd /temp/dev && bun install --frozen-lockfile

# Copy node_modules and project files
FROM base AS prerelease
COPY --from=install /temp/dev/node_modules ./node_modules
COPY . .

# Set production environment and expose port
ENV NODE_ENV=production
EXPOSE 3001

# Command to run the application
CMD ["bun", "run", "src/index.ts"]
