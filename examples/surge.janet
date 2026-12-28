# Install Surge XT and Surge XT Effects in the selected native format.
(import ../lib/pattern :as p)

(def clap-synth {:format :clap :id "org.surge-synth-team.surge-xt"})
(def clap-fx {:format :clap :id "org.surge-synth-team.surge-xt-fx"})
(def lv2-synth {:format :lv2 :id "https://surge-synthesizer.github.io/lv2/surge-xt"})
(def lv2-fx {:format :lv2 :id "https://surge-synth-team.org//plugins/Surge_XT_Effects"})
(def vst3-synth {:format :vst3 :id "ABCDEF019182FAEB566D624153675854"})
(def vst3-fx {:format :vst3 :id "ABCDEF019182FAEB566D624153465854"})

# Use the clap, lv2 or vst3 pair.
(def synth (daw/plugin :surge clap-synth))
(def effect (daw/plugin :effect clap-fx))
(daw/output (daw/track synth {:name "Surge" :effects [effect] :gain 0.25}))
(daw/tempo 128)

(def notes (p/steps 0.5 [36 43 48 nil 39 46 51 43]))
(def part (p/map |[:note synth $ 105] notes))
(daw/score (p/loop part) {:duration 24})
