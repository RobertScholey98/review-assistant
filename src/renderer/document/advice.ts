import { useEffect, useState } from "react";
import type { Advice } from "../../core/reading";
import type { ReviewView } from "../../core/types";
import type { Api } from "../api";

type Answer = {busy:boolean; text?:string; error?:string; model?:string};
/** A single explicit interaction starts at most one run. Polls are reads of its opaque handle. */
export function useAdvice(api: Api, review: ReviewView, job?: Advice): Answer {
  const [answer, set] = useState<Answer>({busy:!!job});
  const request = JSON.stringify(job);
  const id = review.review.id;
  useEffect(() => {
    if (!job || !api.advice) {set({busy:false}); return;}
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 180000;
    set({busy:true});
    async function read(input: Advice | {key:string}) {
      try {
        const result = await api.advice!(id,input);
        if (disposed) return;
        if (!result.ok) return set({busy:false,error:result.error.message});
        const {key, model, text} = result.data;
        if (text !== undefined) return set({busy:false, model, text});
        if (Date.now() > deadline) return set({busy:false,error:"Still waiting. Check Writer details before trying again."});
        set({busy:true,model});
        timer = setTimeout(() => void read({key}),1500);
      } catch {if (!disposed) set({busy:false,error:"Connection interrupted. Check Writer details."});}
    }
    timer = setTimeout(() => void read(job),0);
    return () => {disposed=true;clearTimeout(timer);};
  },[api,id,request]);
  return answer;
}
