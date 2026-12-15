(import ./trace-helper :as external)
(import ../lib/pattern :as p)
(def synth (daw/plugin :tone ;[{:format :perone :path "build/test/fixture.perone"} {:gain 0.2}] {:gain 0.001}))
(def fx (daw/plugin "build/test/effect.perone"))
(def track (daw/track (daw/through synth fx)))
(daw/output (daw/master track))
(def items @[])
(external/fill items synth)
(for i 0 1200
  (def t (* i 0.005))
  (array/push items [t (+ t 0.03) [:note synth (+ 60 (% i 12)) 80]]
                    [t t [:param track :pan (if (= i 591) 1 0)]]))
(array/push items [0 6.5 [:note synth 48 90]])
(array/push items [0.2 0.2 [:param synth :gain 0.002]])
# These boundaries round to the same samples as 6.6 and 6.7 at both test rates.
(array/push items [6.5 6.600005 [:note synth 60 90]]
                  [6.600005 6.699995 [:note synth 61 90]]
                  [6.699995 6.8 [:note synth 62 90]])
(daw/tempo 60)
(daw/score (p/events 7 items))
