# Balanced-ternary producer map

The face keeps the original vertical reflection convention, but does **not**
identify its top and bottom halves. The independent source is

```text
T : 8 × 8
B : 8 × 8
```

For every paired cell, the fork stores the admissible producer coordinates

```text
synthesis = T + B - 1   ∈ {-1, 0, +1}
residual  = T - B       ∈ {-1, 0, +1}
```

The four valid states are:

```text
(T,B) = (0,0) -> (-1,  0)
(T,B) = (0,1) -> ( 0, -1)
(T,B) = (1,0) -> ( 0, +1)
(T,B) = (1,1) -> (+1,  0)
```

Reconstruction is exact:

```text
T = (synthesis + residual + 1) / 2
B = (synthesis - residual + 1) / 2
```

Thus the producer is a source-preserving product carrier, not either input
shape and not a top/bottom mirror. Swapping the halves is an explicit
involution: synthesis is fixed and residual changes sign. It is not quotiented
unless a later consumer proves invariance under that swap.

Drawing mode uses an exact producer map. The low digest half carries the
16-byte top/bottom source address; the high half carries a residual derived
from the packed balanced producer. This bypasses the impossible search for an
exact SHA-256 visual preimage without presenting the producer map as a
cryptographic hash. SHA-256 remains the separate mining/integrity lane.
