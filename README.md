# TurnMaker

Logiciel de FAO pour tour CNC 2 axes (X, Z), qui tourne dans le navigateur. Il fonctionne comme FoamMaker et MillMaker et en reprend le style.

1. **Préparation** : import de la pièce (STEP, IGES, STL, OBJ) ou dessin par étages (diamètres, longueurs, chanfreins, alésages). L'axe de révolution est trouvé automatiquement. On règle ensuite le brut (barre ou tube, diamètre du commerce), le serrage dans le mandrin (longueur serrée, sortie des mors, zone de tronçonnage) et le zéro pièce.
2. **Usinage** : dressage, chariotage ébauche et finition, perçage, alésage ébauche et finition, gorges, filetage (G33, pénétration sur le flanc) et tronçonnage, avec le choix de l'outil et des conditions de coupe (vitesse de coupe, avance par tour, G96 possible).
3. **Simulation & G-code** : pièce avant et après, lecture pas à pas synchronisée avec le G-code, écart avec la pièce dessinée, filets en hélice, détection des rapides dans la matière et des contacts avec le mandrin. Le G-code se télécharge ensuite.
4. **Commande** : pilotage d'un grblHAL en mode tour par USB (Web Serial, Edge ou Chrome) ou d'un FluidNC en WiFi. On y fait les déplacements X/Z, le zéro Z sur la face, le zéro X au diamètre mesuré, la broche M3/M4 et l'envoi du programme. LinuxCNC : fichier `.ngc` seulement.
5. **Outils** : bibliothèque (outils à charioter, barres d'alésage, outils à gorge, à tronçonner, à fileter, forets) et calcul des conditions de coupe selon la matière (carbure ou HSS). Programmes rapides : dressage, chariotage, filetage ISO.
6. **Machine** : tourelle avant ou arrière, X au diamètre ou au rayon, courses, mandrin, broche (codeur, G96), changement d'outil, moteurs et modèle 3D (remplaçable par tes propres fichiers STL).

Les projets s'enregistrent en `.turn`, les machines en `.tmmachine`. Les outils et les machines restent dans le navigateur.

## Lancer en local

Les modules ES demandent un serveur HTTP, par exemple :

```
npx serve .
```

Après une modification d'un fichier JS, lance `node tools/stamp.mjs` pour mettre à jour les numéros de version dans `index.html`.

## Licence

Voir `LICENSE`.
