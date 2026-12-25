import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { MapScreen } from '../screens/MapScreen';
import { ParkingDetailsScreen } from '../screens/ParkingDetailsScreen';
import { t } from '../i18n';
import { RootStackParamList } from '../types/parking';

const Stack = createNativeStackNavigator<RootStackParamList>();

export const Navigation: React.FC = () => (
  <NavigationContainer>
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#3B82F6' },
        headerTintColor: '#ffffff',
        headerTitleStyle: { fontWeight: 'bold' },
        headerTitleAlign: 'center',
      }}
    >
      <Stack.Screen
        name="Map"
        component={MapScreen}
        // Full-screen map: the search row and buttons float over it and sit
        // below the status bar themselves (safe-area insets). A stack header
        // here covered them on iOS.
        options={{ title: 'FreePark', headerShown: false }}
      />
      <Stack.Screen
        name="ParkingDetails"
        component={ParkingDetailsScreen}
        options={{ title: t('Hours & rules') }}
      />
    </Stack.Navigator>
  </NavigationContainer>
);
