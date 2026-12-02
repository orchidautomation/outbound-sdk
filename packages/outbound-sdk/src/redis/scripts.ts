// A sliding-window log in a sorted set: one member per request, scored by
// its time. The whole check runs in one script, so two processes can never
// both take the last slot.
//
// KEYS[1] the log, KEYS[2] the pause. ARGV: now, a unique member, then one
// (window length in ms, requests allowed) pair per window.
export const RESERVE = `
local now = tonumber(ARGV[1])
local paused = tonumber(redis.call('GET', KEYS[2]) or '0')
if paused > now then return paused - now end
local longest = 0
local wait = 0
for i = 3, #ARGV, 2 do
  local per = tonumber(ARGV[i])
  local limit = tonumber(ARGV[i + 1])
  if per > longest then longest = per end
  local used = redis.call('ZCOUNT', KEYS[1], '(' .. (now - per), '+inf')
  if used >= limit then
    local blocker = redis.call('ZREVRANGE', KEYS[1], limit - 1, limit - 1, 'WITHSCORES')
    local w = tonumber(blocker[2] or now) + per - now
    if w < 1 then w = 1 end
    if w > wait then wait = w end
  end
end
if wait > 0 then return wait end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - longest)
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('PEXPIRE', KEYS[1], longest + 1000)
return 0
`;

// All log/pause key pairs in one credential's hash slot. ARGV starts with
// now, the reservation count, then each bucket's window count, unique member
// and (window length, requests allowed) pairs.
export const RESERVE_MANY = `
local now = tonumber(ARGV[1])
local groupCount = tonumber(ARGV[2])
local arg = 3
local wait = 0
local groups = {}
for group = 1, groupCount do
  local windowCount = tonumber(ARGV[arg])
  local unique = ARGV[arg + 1]
  arg = arg + 2
  local longest = 0
  local bucketWait = math.max(0, tonumber(redis.call('GET', KEYS[group * 2]) or '0') - now)
  local windows = {}
  for index = 1, windowCount do
    local per = tonumber(ARGV[arg])
    local limit = tonumber(ARGV[arg + 1])
    arg = arg + 2
    windows[index] = {per, limit}
    if per > longest then longest = per end
    local used = redis.call('ZCOUNT', KEYS[group * 2 - 1], '(' .. (now - per), '+inf')
    if used >= limit then
      local blocker = redis.call('ZREVRANGE', KEYS[group * 2 - 1], limit - 1, limit - 1, 'WITHSCORES')
      local blocked = tonumber(blocker[2] or now) + per - now
      if blocked < 1 then blocked = 1 end
      if blocked > bucketWait then bucketWait = blocked end
    end
  end
  if bucketWait > wait then wait = bucketWait end
  groups[group] = {windowCount, unique, longest, windows}
end
if wait > 0 then return wait end
arg = 3
for group = 1, groupCount do
  local windowCount = tonumber(ARGV[arg])
  local unique = ARGV[arg + 1]
  arg = arg + 2 + windowCount * 2
  local longest = groups[group][3]
  local key = KEYS[group * 2 - 1]
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - longest)
  redis.call('ZADD', key, now, unique)
  redis.call('PEXPIRE', key, longest + 1000)
end
return 0
`;

// KEYS[1] the pause. ARGV: until, now. A later pause is never shortened.
export const PAUSE = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local wanted = tonumber(ARGV[1])
if wanted > current then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', math.max(1, wanted - tonumber(ARGV[2])))
end
return 0
`;

// KEYS[1] the log. ARGV: now, then each window's length in ms.
export const USAGE = `
local now = tonumber(ARGV[1])
local used = {}
for i = 2, #ARGV do
  used[#used + 1] = redis.call('ZCOUNT', KEYS[1], '(' .. (now - tonumber(ARGV[i])), '+inf')
end
return used
`;

// Reads active legacy lane entries before their hash tag moves to the
// credential key. KEYS[1] the old lane log, KEYS[2] its old pause.
export const READ_LEGACY_LANE = `
local now = tonumber(ARGV[1])
local longest = tonumber(ARGV[2])
local entries = redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. (now - longest), '+inf', 'WITHSCORES')
local paused = tonumber(redis.call('GET', KEYS[2]) or '0')
return {entries, paused}
`;

// Copies the legacy lane state into the new credential hash slot. KEYS[1]
// the new log, KEYS[2] the new pause. ARGV: now, longest, pause, count,
// followed by member/score pairs.
export const COPY_LEGACY_LANE = `
local now = tonumber(ARGV[1])
local longest = tonumber(ARGV[2])
local wantedPause = tonumber(ARGV[3])
local count = tonumber(ARGV[4])
local current = tonumber(redis.call('GET', KEYS[2]) or '0')
if wantedPause > current then
  redis.call('SET', KEYS[2], ARGV[3], 'PX', math.max(1, wantedPause - now))
end
local arg = 5
for index = 1, count do
  redis.call('ZADD', KEYS[1], ARGV[arg + 1], ARGV[arg])
  arg = arg + 2
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - longest)
redis.call('PEXPIRE', KEYS[1], longest + 1000)
return 0
`;

// KEYS[1] the slowdown factor. ARGV: the factor, how long to keep it in ms.
export const WRITE_FACTOR = `
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 0
`;

// KEYS[1] the slowdown factor.
export const READ_FACTOR = `
return redis.call('GET', KEYS[1])
`;
