------------------------- MODULE CredentialBackfill -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Credentials, Users, Keys

VARIABLES credentialKey, credentialRevoked, ownerBefore, owner, linkKey, linkLive, runs

vars == <<credentialKey, credentialRevoked, ownerBefore, owner, linkKey, linkLive, runs>>

NoUser == "no-user"
NoLink == "no-link"

LiveLinks(k) == {u \in Users : linkLive[u] /\ linkKey[u] = k}

Init == /\ credentialKey \in [Credentials -> Keys]
        /\ credentialRevoked \in [Credentials -> BOOLEAN]
        /\ ownerBefore \in [Credentials -> Users \cup {NoUser}]
        /\ owner = ownerBefore
        /\ linkKey \in [Users -> Keys \cup {NoLink}]
        /\ linkLive \in [Users -> BOOLEAN]
        /\ runs = 0

Backfill == /\ runs < 2
            /\ owner' = [c \in Credentials |->
                 IF /\ owner[c] = NoUser
                    /\ ~credentialRevoked[c]
                    /\ Cardinality(LiveLinks(credentialKey[c])) = 1
                 THEN CHOOSE u \in LiveLinks(credentialKey[c]) : TRUE
                 ELSE owner[c]]
            /\ runs' = runs + 1
            /\ UNCHANGED <<credentialKey, credentialRevoked, ownerBefore, linkKey, linkLive>>

Done == /\ runs = 2
        /\ UNCHANGED vars

Next == Backfill \/ Done
Spec == Init /\ [][Next]_vars

TypeOK == /\ credentialKey \in [Credentials -> Keys]
          /\ credentialRevoked \in [Credentials -> BOOLEAN]
          /\ ownerBefore \in [Credentials -> Users \cup {NoUser}]
          /\ owner \in [Credentials -> Users \cup {NoUser}]
          /\ linkKey \in [Users -> Keys \cup {NoLink}]
          /\ linkLive \in [Users -> BOOLEAN]
          /\ runs \in 0..2

OwnersNeverChange ==
  \A c \in Credentials : ownerBefore[c] # NoUser => owner[c] = ownerBefore[c]

UniqueLiveLinkBinds ==
  runs > 0 =>
    \A c \in Credentials, u \in Users :
      (/\ ownerBefore[c] = NoUser
       /\ ~credentialRevoked[c]
       /\ LiveLinks(credentialKey[c]) = {u}) => owner[c] = u

OtherLegacyStayUnbound ==
  \A c \in Credentials :
    (/\ ownerBefore[c] = NoUser
     /\ (credentialRevoked[c] \/ Cardinality(LiveLinks(credentialKey[c])) # 1)) =>
      owner[c] = NoUser
=============================================================================
