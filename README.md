# Framescaper

Framescaper owns its application source, tests, and product CI.

## Build from source

Use the Node.js version in the assembled workspace’s `.nvmrc`.

```sh
git submodule update --init --depth 1 .scape/common
node .scape/common/.github/actions/assemble-workspace/main.mjs
cd .scape/workspace
npm ci
npm run build:browser:framescaper
```

See the [repository ownership guide](https://github.com/mindscaper-org/common/blob/main/docs/architecture/repository-ownership.md) for cross-repository development and verification.

Source is licensed under [AGPL-3.0-only](LICENSE).
