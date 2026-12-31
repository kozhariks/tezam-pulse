export interface PulseBuildManifest {readonly schema:'pulse-build-manifest/v1';readonly buildId:string;readonly files:readonly {readonly path:string;readonly bytes:number;readonly sha256:string}[];readonly totalBytes:number;readonly buildDigest:string}
export function hashPulseBuild(input:{root:string;buildId:string;paths:readonly string[]}):Promise<PulseBuildManifest>;
