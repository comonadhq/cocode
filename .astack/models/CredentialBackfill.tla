------------------------- MODULE CredentialBackfill -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Credentials, Users, Keys

VARIABLES credentialKey, credentialRevoked, credentialMinted, ownerBefore, owner,
          linkKey, linkLive, linkRevoked, runs

vars == <<credentialKey, credentialRevoked, credentialMinted, ownerBefore, owner,
          linkKey, linkLive, linkRevoked, runs>>

NoUser == "no-user"
NoLink == "no-link"
Times == 1..3
UnlinkRaceMargin == 1

Claimants(c) == {u \in Users :
                   /\ linkKey[u] # NoLink
                   /\ (linkLive[u] \/ linkRevoked[u] >= credentialMinted[c] - UnlinkRaceMargin)}

SoleLiveClaimant(c, u) == /\ Claimants(c) = {u}
                          /\ linkLive[u]
                          /\ linkKey[u] = credentialKey[c]

Init == /\ credentialKey \in [Credentials -> Keys]
        /\ credentialRevoked \in [Credentials -> BOOLEAN]
        /\ credentialMinted \in [Credentials -> Times]
        /\ ownerBefore \in [Credentials -> Users \cup {NoUser}]
        /\ owner = ownerBefore
        /\ linkKey \in [Users -> Keys \cup {NoLink}]
        /\ linkLive \in [Users -> BOOLEAN]
        /\ linkRevoked \in [Users -> Times]
        /\ runs = 0

Backfill == /\ runs < 2
            /\ owner' = [c \in Credentials |->
                 LET LinkBinds(u) ==
                       /\ linkKey[u] = credentialKey[c]
                       /\ linkLive[u]
                       /\ \A v \in Users \ {u} :
                            \/ linkKey[v] = NoLink
                            \/ /\ ~linkLive[v]
                               /\ linkRevoked[v] < credentialMinted[c] - UnlinkRaceMargin
                 IN IF /\ owner[c] = NoUser
                       /\ ~credentialRevoked[c]
                       /\ \E u \in Users : LinkBinds(u)
                    THEN CHOOSE u \in Users : LinkBinds(u)
                    ELSE owner[c]]
            /\ runs' = runs + 1
            /\ UNCHANGED <<credentialKey, credentialRevoked, credentialMinted, ownerBefore,
                           linkKey, linkLive, linkRevoked>>

Done == /\ runs = 2
        /\ UNCHANGED vars

Next == Backfill \/ Done
Spec == Init /\ [][Next]_vars

TypeOK == /\ credentialKey \in [Credentials -> Keys]
          /\ credentialRevoked \in [Credentials -> BOOLEAN]
          /\ credentialMinted \in [Credentials -> Times]
          /\ ownerBefore \in [Credentials -> Users \cup {NoUser}]
          /\ owner \in [Credentials -> Users \cup {NoUser}]
          /\ linkKey \in [Users -> Keys \cup {NoLink}]
          /\ linkLive \in [Users -> BOOLEAN]
          /\ linkRevoked \in [Users -> Times]
          /\ runs \in 0..2

OwnersNeverChange ==
  \A c \in Credentials : ownerBefore[c] # NoUser => owner[c] = ownerBefore[c]

UniqueLiveLinkBinds ==
  runs > 0 =>
    \A c \in Credentials, u \in Users :
      (/\ ownerBefore[c] = NoUser
       /\ ~credentialRevoked[c]
       /\ SoleLiveClaimant(c, u)) => owner[c] = u

OtherLegacyStayUnbound ==
  \A c \in Credentials :
    (/\ ownerBefore[c] = NoUser
     /\ (credentialRevoked[c] \/ ~\E u \in Users : SoleLiveClaimant(c, u))) =>
      owner[c] = NoUser
=============================================================================
