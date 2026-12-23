import {createElement, Fragment} from 'react';
/** Stands in for the workspace, keeping only the slots that review screens fill. */
export const Shell = ({saveNotice, reviewBanner, footer}) => createElement(Fragment, null, saveNotice, reviewBanner, footer);
