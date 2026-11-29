# Spec: per-process cache

## 4. Cache scope

The cache is per-process. It is never shared between processes and is never persisted to disk.

## 5. Invalidation

Entries expire after 60 seconds. No other invalidation is specified.
