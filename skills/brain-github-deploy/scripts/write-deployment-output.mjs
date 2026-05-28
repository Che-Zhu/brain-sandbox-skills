#!/usr/bin/env node

import { main } from './write-brain-deploy-response.mjs'

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
