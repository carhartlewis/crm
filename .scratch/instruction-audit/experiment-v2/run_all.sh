#!/bin/zsh
# Fixed order from the v2 preregistration; waves of 3 in parallel.
cd "${0:A:h}"
waves=("T1 A 1|T1 B 1|T1 C 1" "T2 A 1|T2 B 1|T2 C 1" "T1 C 2|T1 A 2|T1 B 2" "T2 C 2|T2 A 2|T2 B 2" "T1 B 3|T1 C 3|T1 A 3" "T2 B 3|T2 C 3|T2 A 3")
for w in $waves; do
  echo "wave: $w $(date +%T)"
  for t in ${(s:|:)w}; do python3 run_trial.py ${=t} >> runner.log 2>&1 & done
  wait
done
echo "all done $(date +%T)"
