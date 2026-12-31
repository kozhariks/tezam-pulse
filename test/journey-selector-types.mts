import {selectJourneyOptimization, type JourneyReplayInput, type JourneySelection} from '@tezam/pulse/journey-selector';
import {selectJourneyOptimization as root} from '@tezam/pulse';
const same: typeof selectJourneyOptimization = root;
const replay = (x:JourneyReplayInput) => ({completed:true,errors:0,elapsedMs:10,steps:[{id:'open',startMs:0,readyMs:10}],outcome:{ok:true}});
const p:Promise<JourneySelection> = selectJourneyOptimization({journeyId:'demo',buildId:'v1',contractId:'contract',isolation:'test-fixtures-only',cases:[{caseId:'normal',profileId:'wifi',split:'train'},{caseId:'holdout',profileId:'wifi',split:'holdout'}],plans:[{id:'compact'}],check:()=>true,replay});
void [same,p];
