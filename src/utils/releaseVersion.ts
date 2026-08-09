type ParsedVersion = { core: bigint[]; prerelease: string[] };

const VERSION_PATTERN = /^[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(raw: string): ParsedVersion {
  const match = VERSION_PATTERN.exec(raw.trim());
  if (!match) throw new Error(`Invalid release version: ${raw}`);
  return {
    core: [match[1], match[2], match[3], match[4]].map((part) => BigInt(part ?? "0")),
    prerelease: match[5]?.toLowerCase().split(".") ?? []
  };
}

/** 与 lucky-cloud ReleaseVersion 一致的 SemVer 优先级比较（构建元数据不参与比较）。 */
export function compareReleaseVersion(leftRaw: string, rightRaw: string): -1 | 0 | 1 {
  const left = parseVersion(leftRaw);
  const right = parseVersion(rightRaw);
  for (let index = 0; index < left.core.length; index += 1) {
    if (left.core[index] > right.core[index]) return 1;
    if (left.core[index] < right.core[index]) return -1;
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;

  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    if (index >= left.prerelease.length) return -1;
    if (index >= right.prerelease.length) return 1;
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const leftNumber = BigInt(leftPart);
      const rightNumber = BigInt(rightPart);
      if (leftNumber > rightNumber) return 1;
      if (leftNumber < rightNumber) return -1;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart > rightPart ? 1 : -1;
    }
  }
  return 0;
}
