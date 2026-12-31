import { auditJourney, compareJourneyRuns, type JourneyTrace, type JourneyOutcomeRun } from '@tezam/pulse/journey';
import { auditJourney as auditRoot } from '@tezam/pulse';
const trace: JourneyTrace = {pairId:'p1',caseId:'catalog',profileId:'slow4g',elapsedMs:10,errors:0,completed:true,steps:[{id:'open',startMs:0,readyMs:5,captureComplete:true,requests:[{label:'main',kind:'asset',startMs:0,endMs:4,transferBytes:12,result:'ok'}]}]};
const audited = auditJourney({journeyId:'demo',runs:[trace]});
const same: typeof auditJourney = auditRoot;
const run: JourneyOutcomeRun = {...trace,outcome:{ok:true}};
const report = compareJourneyRuns({journeyId:'demo',referenceBuild:'v1',candidateBuild:'v2',contractId:'test',requiredGroups:[{caseId:'catalog',profileId:'slow4g'}],reference:[run],candidate:[run],check: (value) => typeof value === 'object' && value !== null});
const eligible: boolean = report.eligible;
void [audited,same,eligible];
