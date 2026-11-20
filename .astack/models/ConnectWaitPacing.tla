------------------------- MODULE ConnectWaitPacing -------------------------
EXTENDS Naturals

CONSTANTS ConnectWaitLifetime, ConnectWaitHorizon

VARIABLES connectWaitClock, connectWaitChecked, connectWaitHeldUntil, connectWaitHost,
          connectWaitHostUntil, connectWaitTrusted, connectWaitConnected, connectWaitMints,
          connectWaitWasted, connectWaitEverDenied

connectWaitVars == <<connectWaitClock, connectWaitChecked, connectWaitHeldUntil, connectWaitHost,
                     connectWaitHostUntil, connectWaitTrusted, connectWaitConnected,
                     connectWaitMints, connectWaitWasted, connectWaitEverDenied>>

ConnectWaitHostStates == {"none", "waiting", "denied"}

ConnectWaitHeld == connectWaitHeldUntil > connectWaitClock

ConnectWaitHostLive ==
  /\ connectWaitHost # "none"
  /\ connectWaitHostUntil > connectWaitClock

ConnectWaitInit ==
  /\ connectWaitClock = 0
  /\ connectWaitChecked = FALSE
  /\ connectWaitHeldUntil = 0
  /\ connectWaitHost = "none"
  /\ connectWaitHostUntil = 0
  /\ connectWaitTrusted = FALSE
  /\ connectWaitConnected = FALSE
  /\ connectWaitMints = 0
  /\ connectWaitWasted = 0
  /\ connectWaitEverDenied = FALSE

ConnectWaitTick ==
  /\ connectWaitClock < ConnectWaitHorizon
  /\ connectWaitClock' = connectWaitClock + 1
  /\ connectWaitChecked' = FALSE
  /\ UNCHANGED <<connectWaitHeldUntil, connectWaitHost, connectWaitHostUntil, connectWaitTrusted,
                 connectWaitConnected, connectWaitMints, connectWaitWasted,
                 connectWaitEverDenied>>

ConnectWaitApprove ==
  /\ ConnectWaitHostLive
  /\ connectWaitHost = "waiting"
  /\ connectWaitTrusted' = TRUE
  /\ UNCHANGED <<connectWaitClock, connectWaitChecked, connectWaitHeldUntil, connectWaitHost,
                 connectWaitHostUntil, connectWaitConnected, connectWaitMints, connectWaitWasted,
                 connectWaitEverDenied>>

ConnectWaitDeny ==
  /\ ConnectWaitHostLive
  /\ connectWaitHost = "waiting"
  /\ ~connectWaitTrusted
  /\ connectWaitHost' = "denied"
  /\ connectWaitEverDenied' = TRUE
  /\ UNCHANGED <<connectWaitClock, connectWaitChecked, connectWaitHeldUntil, connectWaitHostUntil,
                 connectWaitTrusted, connectWaitConnected, connectWaitMints, connectWaitWasted>>

ConnectWaitReexchange ==
  /\ connectWaitConnected' = connectWaitTrusted
  /\ connectWaitHeldUntil' =
       IF connectWaitTrusted \/ connectWaitHost = "denied" THEN 0 ELSE connectWaitHeldUntil
  /\ UNCHANGED <<connectWaitHost, connectWaitHostUntil, connectWaitMints, connectWaitWasted>>

ConnectWaitMint ==
  /\ connectWaitMints' = connectWaitMints + 1
  /\ connectWaitWasted' = IF ConnectWaitHeld THEN connectWaitWasted + 1 ELSE connectWaitWasted
  /\ connectWaitConnected' = connectWaitTrusted
  /\ IF connectWaitTrusted
       THEN UNCHANGED <<connectWaitHeldUntil, connectWaitHost, connectWaitHostUntil>>
     ELSE IF ConnectWaitHostLive
       THEN /\ connectWaitHeldUntil' =
                 IF connectWaitHost = "waiting" THEN connectWaitHostUntil ELSE 0
            /\ UNCHANGED <<connectWaitHost, connectWaitHostUntil>>
     ELSE /\ connectWaitHost' = "waiting"
          /\ connectWaitHostUntil' = connectWaitClock + ConnectWaitLifetime
          /\ connectWaitHeldUntil' = connectWaitClock + ConnectWaitLifetime

ConnectWaitCheck ==
  /\ ~connectWaitConnected
  /\ ~connectWaitChecked
  /\ connectWaitChecked' = TRUE
  /\ IF ConnectWaitHeld THEN ConnectWaitReexchange ELSE ConnectWaitMint
  /\ UNCHANGED <<connectWaitClock, connectWaitTrusted, connectWaitEverDenied>>

ConnectWaitNext ==
  \/ ConnectWaitTick
  \/ ConnectWaitApprove
  \/ ConnectWaitDeny
  \/ ConnectWaitCheck

ConnectWaitSpec == ConnectWaitInit /\ [][ConnectWaitNext]_connectWaitVars

ConnectWaitTypeOK ==
  /\ connectWaitClock \in 0..ConnectWaitHorizon
  /\ connectWaitChecked \in BOOLEAN
  /\ connectWaitHeldUntil \in 0..(ConnectWaitHorizon + ConnectWaitLifetime)
  /\ connectWaitHost \in ConnectWaitHostStates
  /\ connectWaitHostUntil \in 0..(ConnectWaitHorizon + ConnectWaitLifetime)
  /\ connectWaitTrusted \in BOOLEAN
  /\ connectWaitConnected \in BOOLEAN
  /\ connectWaitMints \in 0..(ConnectWaitHorizon + 1)
  /\ connectWaitWasted \in 0..(ConnectWaitHorizon + 1)
  /\ connectWaitEverDenied \in BOOLEAN

ConnectWaitNoMintWhileHeld == connectWaitWasted = 0

ConnectWaitOneMintPerRequest ==
  ~connectWaitEverDenied =>
    connectWaitMints <= connectWaitClock \div ConnectWaitLifetime + 1

ConnectWaitConnectedTrusted == connectWaitConnected => connectWaitTrusted
=============================================================================
