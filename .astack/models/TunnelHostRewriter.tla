------------------------- MODULE TunnelHostRewriter -------------------------
EXTENDS Naturals, Sequences

CONSTANTS TunnelMaxMessages, TunnelMaxDeclared, TunnelMaxRaw

VARIABLES tunnelWire, tunnelSentRoles, tunnelOut, tunnelStage, tunnelRemaining,
          tunnelWireRaw, tunnelMessages, tunnelLoads

tunnelVars == <<tunnelWire, tunnelSentRoles, tunnelOut, tunnelStage, tunnelRemaining,
                tunnelWireRaw, tunnelMessages, tunnelLoads>>

TunnelFramings == {"length", "none", "raw"}
TunnelToken == [role : {"head", "body"}, looksLikeHead : BOOLEAN,
                framing : TunnelFramings \cup {"-"}, declared : 0..TunnelMaxDeclared]
TunnelBody(looks) == [role |-> "body", looksLikeHead |-> looks, framing |-> "-", declared |-> 0]
TunnelRoles(seq) == [i \in 1..Len(seq) |-> seq[i].role]

TunnelHosts == {"standIn", "loopback", "external"}
TunnelOrigins == {"script", "static"}
TunnelDestinations == {"environment", "blocked", "internet", "phone"}
TunnelLoadRecord == [origin : TunnelOrigins, host : TunnelHosts, destination : TunnelDestinations]
TunnelRouted(origin, host) == IF origin = "script" /\ host = "loopback" THEN "standIn" ELSE host
TunnelDestination(host) == CASE host = "standIn" -> "environment"
                              [] host = "loopback" -> "blocked"
                              [] OTHER -> "internet"

TunnelInit == /\ tunnelWire = <<>>
              /\ tunnelSentRoles = <<>>
              /\ tunnelOut = <<>>
              /\ tunnelStage = "head"
              /\ tunnelRemaining = 0
              /\ tunnelWireRaw = FALSE
              /\ tunnelMessages = 0
              /\ tunnelLoads = {}

TunnelSendMessage ==
  /\ ~tunnelWireRaw
  /\ tunnelMessages < TunnelMaxMessages
  /\ \E framing \in TunnelFramings, declared \in 0..TunnelMaxDeclared,
        looks \in [1..TunnelMaxDeclared -> BOOLEAN] :
       LET head == [role |-> "head", looksLikeHead |-> TRUE, framing |-> framing,
                    declared |-> declared]
           body == IF framing = "length"
                   THEN [i \in 1..declared |-> TunnelBody(looks[i])]
                   ELSE <<>>
       IN /\ tunnelWire' = tunnelWire \o <<head>> \o body
          /\ tunnelSentRoles' = tunnelSentRoles \o TunnelRoles(<<head>> \o body)
          /\ tunnelWireRaw' = (framing = "raw")
  /\ tunnelMessages' = tunnelMessages + 1
  /\ UNCHANGED <<tunnelOut, tunnelStage, tunnelRemaining, tunnelLoads>>

TunnelSendRaw ==
  /\ tunnelWireRaw
  /\ Len(tunnelSentRoles) < TunnelMaxMessages * (1 + TunnelMaxDeclared) + TunnelMaxRaw
  /\ \E looks \in BOOLEAN :
       /\ tunnelWire' = Append(tunnelWire, TunnelBody(looks))
       /\ tunnelSentRoles' = Append(tunnelSentRoles, "body")
  /\ UNCHANGED <<tunnelOut, tunnelStage, tunnelRemaining, tunnelWireRaw, tunnelMessages,
                 tunnelLoads>>

TunnelTake ==
  /\ tunnelWire # <<>>
  /\ LET token == Head(tunnelWire)
         passed == Append(tunnelOut, [role |-> token.role, rewritten |-> FALSE])
     IN /\ tunnelWire' = Tail(tunnelWire)
        /\ CASE tunnelStage = "head" /\ token.looksLikeHead ->
                  /\ tunnelOut' = Append(tunnelOut, [role |-> token.role, rewritten |-> TRUE])
                  /\ tunnelRemaining' = token.declared
                  /\ tunnelStage' = CASE token.framing = "raw" -> "raw"
                                      [] token.framing = "length" /\ token.declared > 0 -> "length"
                                      [] OTHER -> "head"
             [] tunnelStage = "head" ->
                  /\ tunnelOut' = passed
                  /\ tunnelStage' = "raw"
                  /\ UNCHANGED tunnelRemaining
             [] tunnelStage = "length" ->
                  /\ tunnelOut' = passed
                  /\ tunnelRemaining' = tunnelRemaining - 1
                  /\ tunnelStage' = IF tunnelRemaining = 1 THEN "head" ELSE "length"
             [] OTHER ->
                  /\ tunnelOut' = passed
                  /\ UNCHANGED <<tunnelStage, tunnelRemaining>>
  /\ UNCHANGED <<tunnelSentRoles, tunnelWireRaw, tunnelMessages, tunnelLoads>>

TunnelLoad ==
  /\ \E origin \in TunnelOrigins, host \in TunnelHosts :
       tunnelLoads' = {[origin |-> origin, host |-> host,
                           destination |-> TunnelDestination(TunnelRouted(origin, host))]}
  /\ UNCHANGED <<tunnelWire, tunnelSentRoles, tunnelOut, tunnelStage, tunnelRemaining,
                 tunnelWireRaw, tunnelMessages>>

TunnelNext == TunnelSendMessage \/ TunnelSendRaw \/ TunnelTake \/ TunnelLoad
TunnelSpec == TunnelInit /\ [][TunnelNext]_tunnelVars

TunnelTypeOK ==
  /\ tunnelWire \in Seq(TunnelToken)
  /\ tunnelSentRoles \in Seq({"head", "body"})
  /\ tunnelOut \in Seq([role : {"head", "body"}, rewritten : BOOLEAN])
  /\ tunnelStage \in {"head", "length", "raw"}
  /\ tunnelRemaining \in 0..TunnelMaxDeclared
  /\ tunnelWireRaw \in BOOLEAN
  /\ tunnelMessages \in 0..TunnelMaxMessages
  /\ tunnelLoads \subseteq TunnelLoadRecord

TunnelBodyUntouched == \A i \in 1..Len(tunnelOut) :
                         tunnelOut[i].role = "body" => ~tunnelOut[i].rewritten

TunnelNothingLost == TunnelRoles(tunnelOut) \o TunnelRoles(tunnelWire) = tunnelSentRoles

TunnelNeverPhone == \A load \in tunnelLoads : load.destination # "phone"

TunnelScriptRouted == \A load \in tunnelLoads :
                        load.origin = "script" /\ load.host = "loopback" =>
                          load.destination = "environment"
=============================================================================
